//! One elevated TUN session. There is no way to choose an executable.
//!
//! Windows: the first argument is a pipe name `\\.\pipe\vvvion-<32 hex>`, the second
//! identifies the requesting app process.
//! Linux: no arguments; pkexec starts the helper and the app talks through its input and output.

#[cfg(windows)]
fn main() {
    let mut args = std::env::args();
    let _argv0 = args.next();
    let pipe = args.next().unwrap_or_default();
    let caller = args.next().and_then(|arg| arg.parse::<u32>().ok()).filter(|&pid| pid != 0);
    let Some(caller) = caller else { std::process::exit(2) };
    if args.next().is_some() || !vvvion_vpn_helper::valid_pipe_name(&pipe) {
        std::process::exit(2);
    }
    if let Err(code) = windows::serve(&pipe, caller) {
        std::process::exit(code);
    }
}

#[cfg(target_os = "linux")]
fn main() {
    if std::env::args().count() != 1 {
        std::process::exit(2);
    }
    if let Err(code) = linux::serve() {
        std::process::exit(code);
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
fn main() {
    eprintln!("vvvion-vpn-helper runs only on Windows and Linux");
    std::process::exit(1);
}

#[cfg(target_os = "linux")]
mod linux {
    use std::io::{Read, Write};
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Command, Stdio};
    use std::sync::{Arc, Mutex, MutexGuard};
    use std::time::{Duration, Instant};
    use vvvion_vpn_helper::{decode, expected_core_sha256, install_blocks_tun, sha256_hex, Reply, Request, CORE, MAX_MESSAGE};

    type Slot = Arc<Mutex<Option<Child>>>;

    fn lock(slot: &Slot) -> MutexGuard<'_, Option<Child>> {
        slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn serve() -> Result<(), i32> {
        // SAFETY: the call has no arguments and cannot fail.
        if unsafe { libc::geteuid() } != 0 {
            return Err(3);
        }
        let slot = Slot::default();
        watch(slot.clone());
        let (mut input, mut output) = (std::io::stdin().lock(), std::io::stdout().lock());
        // The end of input means that the app has gone.
        while let Ok(frame) = read_frame(&mut input) {
            let reply = match decode(&frame) {
                Ok(Request::Status) => Reply::ok(lock(&slot).as_mut().is_some_and(|child| matches!(child.try_wait(), Ok(None)))),
                Ok(Request::Stop) => {
                    stop(&slot);
                    Reply::ok(false)
                }
                Ok(Request::Start { config }) => match start(&slot, &config) {
                    Ok(()) => Reply::ok(true),
                    Err(message) => Reply::err(message),
                },
                Err(message) => Reply::err(message),
            };
            if write_reply(&mut output, &reply).is_err() {
                break;
            }
        }
        stop(&slot);
        Ok(())
    }

    /// The app sees that the core has died by the end of the helper.
    fn watch(slot: Slot) {
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(500));
            if lock(&slot).as_mut().is_some_and(|child| !matches!(child.try_wait(), Ok(None))) {
                std::process::exit(4);
            }
        });
    }

    fn start(slot: &Slot, config: &serde_json::Value) -> Result<(), &'static str> {
        let mut slot = lock(slot);
        if slot.is_some() {
            return Err("busy");
        }
        let helper = std::env::current_exe().map_err(|_| "start")?;
        if install_blocks_tun(&helper) {
            return Err("install");
        }
        let binary = helper.with_file_name(CORE);
        if sha256_hex(&std::fs::read(&binary).map_err(|_| "hash")?) != expected_core_sha256() {
            return Err("hash");
        }
        let mut command = Command::new(&binary);
        command.args(["run", "-c", "stdin", "--disable-color"]).current_dir("/").stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
        // SAFETY: only an async-signal-safe call between fork and exec. This runs on the main
        // thread, which lives as long as the helper, so the core never outlives the helper.
        unsafe {
            command.pre_exec(|| {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let mut child = command.spawn().map_err(|_| "start")?;
        let payload = serde_json::to_vec(config).map_err(|_| "start")?;
        let sent = child.stdin.take().map(|mut input| input.write_all(&payload));
        if !matches!(sent, Some(Ok(()))) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("start");
        }
        *slot = Some(child);
        Ok(())
    }

    /// Asks first: the core removes its routes on the way out.
    fn stop(slot: &Slot) {
        let Some(mut child) = lock(slot).take() else { return };
        // SAFETY: the child is not reaped yet, so the number is still its own.
        unsafe { libc::kill(child.id() as libc::pid_t, libc::SIGTERM) };
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if !matches!(child.try_wait(), Ok(None)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
    }

    fn read_frame(input: &mut impl Read) -> std::io::Result<Vec<u8>> {
        let mut header = [0_u8; 4];
        input.read_exact(&mut header)?;
        let len = u32::from_le_bytes(header) as usize;
        if len == 0 || len > MAX_MESSAGE {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        let mut body = vec![0_u8; len];
        input.read_exact(&mut body)?;
        Ok(body)
    }

    fn write_reply(output: &mut impl Write, reply: &Reply) -> std::io::Result<()> {
        let body = serde_json::to_vec(reply).map_err(std::io::Error::other)?;
        output.write_all(&(body.len() as u32).to_le_bytes())?;
        output.write_all(&body)?;
        output.flush()
    }
}

#[cfg(windows)]
mod windows {
    use std::ffi::OsString;
    use std::fs::File;
    use std::io::{Read, Write};
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
    use std::path::Path;
    use std::process::{Child, Command, Stdio};
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_BROKEN_PIPE, ERROR_PIPE_CONNECTED, FALSE, HANDLE};
    use windows_sys::Win32::Security::{
        AddAccessAllowedAce, GetLengthSid, GetTokenInformation, InitializeAcl, InitializeSecurityDescriptor,
        SetSecurityDescriptorDacl, TokenUser, ACL, SECURITY_DESCRIPTOR, TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectExtendedLimitInformation, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientProcessId, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES,
        PIPE_WAIT,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    const FILE_SHARE_READ: u32 = 1;
    const FILE_SHARE_DELETE: u32 = 4;

    pub fn serve(pipe_name: &str, caller: u32) -> Result<(), i32> {
        let owner = open_app_process(caller).ok_or(3)?;
        let handle = create_pipe(pipe_name, &owner).map_err(|_| 3_i32)?;
        let connected = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        std::thread::spawn(move || watch_caller(owner));
        {
            let connected = connected.clone();
            // Do not sit on ConnectNamedPipe forever if the app never connects.
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(45));
                if !connected.load(std::sync::atomic::Ordering::SeqCst) {
                    std::process::exit(0);
                }
            });
        }
        unsafe {
            if ConnectNamedPipe(handle, null_mut()) == 0 && GetLastError() != ERROR_PIPE_CONNECTED {
                CloseHandle(handle);
                return Err(3);
            }
            let mut client = 0;
            if GetNamedPipeClientProcessId(handle, &mut client) == 0 ||
                caller != client ||
                open_app_process(client).is_none()
            {
                CloseHandle(handle);
                return Err(3);
            }
        }
        connected.store(true, std::sync::atomic::Ordering::SeqCst);
        let mut pipe = unsafe { File::from_raw_handle(handle as RawHandle) };
        let mut child: Option<(Child, OwnedHandle)> = None;
        while let Ok(frame) = read_frame(&mut pipe) {
            let reply = match vvvion_vpn_helper::decode(&frame) {
                Ok(vvvion_vpn_helper::Request::Status) => {
                    vvvion_vpn_helper::Reply::ok(child.as_mut().is_some_and(|(child, _)| child.try_wait().ok().flatten().is_none()))
                }
                Ok(vvvion_vpn_helper::Request::Stop) => {
                    stop(&mut child);
                    vvvion_vpn_helper::Reply::ok(false)
                }
                Ok(vvvion_vpn_helper::Request::Start { config }) => match start(&mut child, &config) {
                    Ok(()) => vvvion_vpn_helper::Reply::ok(true),
                    Err(message) => vvvion_vpn_helper::Reply::err(message),
                },
                Err(message) => vvvion_vpn_helper::Reply::err(message),
            };
            if write_reply(&mut pipe, &reply).is_err() {
                break;
            }
        }
        stop(&mut child);
        Ok(())
    }

    fn start(slot: &mut Option<(Child, OwnedHandle)>, config: &serde_json::Value) -> Result<(), &'static str> {
        if slot.is_some() {
            return Err("busy");
        }
        let helper = std::env::current_exe().map_err(|_| "start")?;
        if vvvion_vpn_helper::install_blocks_tun(&helper) {
            return Err("install");
        }
        let binary = helper.with_file_name("sing-box.exe");
        let expected = vvvion_vpn_helper::expected_core_sha256();
        let mut file = open_locked(&binary).map_err(|_| "hash")?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).map_err(|_| "hash")?;
        if vvvion_vpn_helper::sha256_hex(&bytes) != expected {
            return Err("hash");
        }
        let mut command = Command::new(&binary);
        command
            .args(["run", "-c", "stdin", "--disable-color"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .current_dir(binary.parent().unwrap_or(Path::new(".")));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        let mut child = command.spawn().map_err(|_| "start")?;
        let payload = serde_json::to_vec(config).map_err(|_| "start")?;
        child.stdin.take().ok_or("start")?.write_all(&payload).map_err(|_| "start")?;
        let job = job_for(&child).map_err(|_| "start")?;
        *slot = Some((child, job));
        let _ = file;
        Ok(())
    }

    fn stop(slot: &mut Option<(Child, OwnedHandle)>) {
        if let Some((mut child, job)) = slot.take() {
            let _ = child.kill();
            let _ = child.wait();
            drop(job);
        }
    }

    fn job_for(child: &Child) -> std::io::Result<OwnedHandle> {
        unsafe {
            let handle = CreateJobObjectW(null_mut(), null_mut());
            if handle.is_null() {
                return Err(std::io::Error::last_os_error());
            }
            let handle = OwnedHandle::from_raw_handle(handle);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                handle.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32,
            ) == 0
                || AssignProcessToJobObject(handle.as_raw_handle(), child.as_raw_handle()) == 0
            {
                return Err(std::io::Error::last_os_error());
            }
            Ok(handle)
        }
    }

    fn open_locked(path: &Path) -> std::io::Result<File> {
        File::options().read(true).share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE).open(path)
    }

    fn create_pipe(name: &str, owner: &OwnedHandle) -> std::io::Result<HANDLE> {
        let wide = wide(name);
        unsafe {
            let mut token = null_mut();
            if OpenProcessToken(owner.as_raw_handle(), TOKEN_QUERY, &mut token) == 0 {
                return Err(std::io::Error::last_os_error());
            }
            let token = OwnedHandle::from_raw_handle(token as RawHandle);
            let mut needed = 0_u32;
            let _ = GetTokenInformation(token.as_raw_handle(), TokenUser, null_mut(), 0, &mut needed);
            if needed == 0 {
                return Err(std::io::Error::last_os_error());
            }
            let mut user_buf = vec![0_u8; needed as usize];
            if GetTokenInformation(
                token.as_raw_handle(),
                TokenUser,
                user_buf.as_mut_ptr().cast(),
                needed,
                &mut needed,
            ) == 0
            {
                return Err(std::io::Error::last_os_error());
            }
            let user = &*(user_buf.as_ptr() as *const TOKEN_USER);
            let sid_len = GetLengthSid(user.User.Sid) as usize;
            let acl_len = std::mem::size_of::<ACL>() + 8 + sid_len;
            let mut acl = vec![0_u8; acl_len];
            if InitializeAcl(acl.as_mut_ptr().cast(), acl_len as u32, 2) == 0
                || AddAccessAllowedAce(acl.as_mut_ptr().cast(), 2, 0x1000_0000, user.User.Sid) == 0
            {
                return Err(std::io::Error::last_os_error());
            }
            let mut descriptor = SECURITY_DESCRIPTOR::default();
            if InitializeSecurityDescriptor((&mut descriptor as *mut SECURITY_DESCRIPTOR).cast(), 1) == 0
                || SetSecurityDescriptorDacl(
                    (&mut descriptor as *mut SECURITY_DESCRIPTOR).cast(),
                    1,
                    acl.as_mut_ptr().cast(),
                    0,
                ) == 0
            {
                return Err(std::io::Error::last_os_error());
            }
            let attributes = windows_sys::Win32::Security::SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<windows_sys::Win32::Security::SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: (&mut descriptor as *mut SECURITY_DESCRIPTOR).cast(),
                bInheritHandle: FALSE,
            };
            let handle = CreateNamedPipeW(
                wide.as_ptr(),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                1,
                64 * 1024,
                64 * 1024,
                0,
                &attributes,
            );
            if handle.is_null() || handle == (-1isize as HANDLE) {
                return Err(std::io::Error::last_os_error());
            }
            Ok(handle)
        }
    }

    fn read_frame(pipe: &mut File) -> std::io::Result<Vec<u8>> {
        let mut header = [0_u8; 4];
        pipe.read_exact(&mut header)?;
        let len = u32::from_le_bytes(header) as usize;
        if len == 0 || len > vvvion_vpn_helper::MAX_MESSAGE {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "size"));
        }
        let mut body = vec![0_u8; len];
        pipe.read_exact(&mut body)?;
        Ok(body)
    }

    fn write_reply(pipe: &mut File, reply: &vvvion_vpn_helper::Reply) -> std::io::Result<()> {
        let body = serde_json::to_vec(reply).map_err(std::io::Error::other)?;
        if body.len() > vvvion_vpn_helper::MAX_MESSAGE {
            return Err(std::io::Error::other("size"));
        }
        pipe.write_all(&(body.len() as u32).to_le_bytes())?;
        pipe.write_all(&body)?;
        pipe.flush()
    }

    fn wide(value: &str) -> Vec<u16> {
        OsString::from(value).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn open_app_process(pid: u32) -> Option<OwnedHandle> {
        use std::os::windows::ffi::OsStringExt;
        let expected = std::env::current_exe().ok()?.with_file_name("vvvion-space-desktop.exe").canonicalize().ok()?;
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
            if process.is_null() {
                return None;
            }
            let process = OwnedHandle::from_raw_handle(process as RawHandle);
            let mut buffer = vec![0_u16; 32768];
            let mut size = buffer.len() as u32;
            let ok = windows_sys::Win32::System::Threading::QueryFullProcessImageNameW(
                process.as_raw_handle(), 0, buffer.as_mut_ptr(), &mut size,
            );
            if ok == 0 {
                return None;
            }
            let image = std::path::PathBuf::from(OsString::from_wide(&buffer[..size as usize])).canonicalize().ok()?;
            (image == expected).then_some(process)
        }
    }

    fn watch_caller(process: OwnedHandle) {
        loop {
            std::thread::sleep(std::time::Duration::from_millis(500));
            let mut code = 0_u32;
            let live = unsafe {
                windows_sys::Win32::System::Threading::GetExitCodeProcess(process.as_raw_handle(), &mut code)
            };
            if live == 0 || code != 259 {
                std::process::exit(0);
            }
        }
    }

    #[allow(dead_code)]
    const _BROKEN: u32 = ERROR_BROKEN_PIPE;
    #[allow(dead_code)]
    const _UNLIMITED: u32 = PIPE_UNLIMITED_INSTANCES;
}
