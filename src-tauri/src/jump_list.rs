//! The menu of the button on the Windows taskbar: the same rows as in the menu of the icon on Linux (linux/app.desktop).

use windows::core::{Interface, Result, HSTRING};
use windows::Win32::Storage::EnhancedStorage::PKEY_Title;
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::UI::Shell::Common::{IObjectArray, IObjectCollection};
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW, ShellLink};

const ROWS: [(&str, &str); 3] = [("Новый вопрос", "vvvion://ask"), ("Сообщения", "vvvion://open/?place=chat"), ("Торренты", "vvvion://torrents")];

pub fn write(identifier: &str) -> Result<()> {
    let program = HSTRING::from(std::env::current_exe().unwrap_or_default().as_os_str());
    // Every object belongs to this thread and is released when it goes out of scope.
    unsafe {
        let list: ICustomDestinationList = CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER)?;
        list.SetAppID(&HSTRING::from(identifier))?;
        let mut slots = 0;
        let _removed: IObjectArray = list.BeginList(&mut slots)?;
        let rows: IObjectCollection = CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER)?;
        for (title, address) in ROWS {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(&program)?;
            link.SetArguments(&HSTRING::from(address))?;
            link.SetIconLocation(&program, 0)?;
            let store: IPropertyStore = link.cast()?;
            store.SetValue(&PKEY_Title, &PROPVARIANT::from(title))?;
            store.Commit()?;
            rows.AddObject(&link)?;
        }
        list.AddUserTasks(&rows.cast::<IObjectArray>()?)?;
        list.CommitList()
    }
}
