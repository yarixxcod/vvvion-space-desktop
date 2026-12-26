//! The window on Linux. GTK packs the webviews of one window into a column and ignores
//! their coordinates, so they are moved into an overlay: the site below, the shell and the
//! title bar above it. GTK asks where each part goes, the answer is the same as on Windows.

use gtk::gdk::{self, WindowEdge};
use gtk::glib::Propagation;
use gtk::prelude::*;
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use tauri::{Manager, Webview, Window};
use url::Url;
use webkit2gtk::{
    DeviceInfoPermissionRequest, NotificationPermissionRequest, PermissionRequestExt, PointerLockPermissionRequest, SettingsExt, UserMediaPermissionRequest,
    UserMediaPermissionRequestExt, WebView, WebViewExt,
};

/// What the window shows now, in logical pixels.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Shape {
    /// A panel of the app covers the site.
    pub native: bool,
    pub sidebar: i32,
    /// Height of the title bar, 0 in full screen.
    pub top: i32,
}

/// Left, top, width and height of a part in a window of the given size.
fn place(part: &str, shape: Shape, width: i32, height: i32) -> (i32, i32, i32, i32) {
    let below = (height - shape.top).max(1);
    match part {
        "titlebar" => (0, 0, width.max(1), shape.top.max(1)),
        "shell" => (0, shape.top, if shape.native { width } else { shape.sidebar }.max(1), below),
        _ => (shape.sidebar, shape.top, (width - shape.sidebar).max(1), below),
    }
}

#[derive(Default)]
struct View {
    overlay: Option<gtk::Overlay>,
    parts: Vec<(&'static str, WebView)>,
    shape: Shape,
    /// A video of the site takes the whole screen.
    video: bool,
}

thread_local! {
    static VIEW: RefCell<View> = RefCell::new(View::default());
}

fn arrange() {
    let (overlay, parts, shape, video) = VIEW.with_borrow(|view| (view.overlay.clone(), view.parts.clone(), view.shape, view.video));
    for (name, part) in parts {
        part.set_visible(name == "site" || !video && (name != "titlebar" || shape.top > 0));
    }
    if let Some(overlay) = overlay {
        overlay.queue_resize();
    }
}

/// GTK asks for the place of every part each time the window changes its size.
fn rectangle(overlay: &gtk::Overlay, child: &gtk::Widget) -> Option<gdk::Rectangle> {
    let (width, height) = (overlay.allocated_width(), overlay.allocated_height());
    VIEW.with(|view| {
        let view = view.try_borrow().ok()?;
        let (name, _) = view.parts.iter().find(|(_, part)| part.upcast_ref::<gtk::Widget>() == child)?;
        let (x, y, w, h) = if view.video { (0, 0, width.max(1), height.max(1)) } else { place(name, view.shape, width, height) };
        Some(gdk::Rectangle::new(x, y, w, h))
    })
}

/// May be called from any thread.
pub fn layout(window: &Window, shape: Shape) {
    let focus = shape.native;
    let _ = window.run_on_main_thread(move || {
        let changed = VIEW.with_borrow_mut(|view| std::mem::replace(&mut view.shape, shape) != shape);
        if changed {
            arrange();
        }
        if focus {
            let shell = VIEW.with_borrow(|view| view.parts.iter().find(|(name, _)| *name == "shell").map(|(_, part)| part.clone()));
            if let Some(shell) = shell {
                shell.grab_focus();
            }
        }
    });
}

/// Must run on the main thread before the window is shown. The order is bottom to top.
pub fn stack(window: &Window, parts: [(&'static str, &Webview); 3], shape: Shape) -> tauri::Result<()> {
    let column = window.default_vbox()?;
    let overlay = gtk::Overlay::new();
    // An empty base: the overlay takes its size from the window, not from a page.
    overlay.add(&gtk::Box::new(gtk::Orientation::Vertical, 0));
    overlay.connect_get_child_position(rectangle);
    column.pack_start(&overlay, true, true, 0);
    VIEW.with_borrow_mut(|view| {
        view.overlay = Some(overlay);
        view.shape = shape;
    });
    for (name, webview) in parts {
        webview.with_webview(move |platform| adopt(name, platform.inner()))?;
    }
    arrange();
    VIEW.with_borrow(|view| {
        if let Some(overlay) = &view.overlay {
            overlay.show_all();
        }
    });
    arrange();
    Ok(())
}

fn adopt(name: &'static str, part: WebView) {
    let Some(overlay) = VIEW.with_borrow(|view| view.overlay.clone()) else { return };
    if let Some(parent) = part.parent().and_then(|parent| parent.downcast::<gtk::Container>().ok()) {
        parent.remove(&part);
    }
    part.set_hexpand(true);
    part.set_vexpand(true);
    overlay.add_overlay(&part);
    resize_by_edges(&part);
    if name == "site" {
        part.connect_enter_fullscreen(|_| {
            VIEW.with_borrow_mut(|view| view.video = true);
            arrange();
            false
        });
        part.connect_leave_fullscreen(|_| {
            VIEW.with_borrow_mut(|view| view.video = false);
            arrange();
            false
        });
    }
    VIEW.with_borrow_mut(|view| view.parts.push((name, part)));
}

const EDGE: f64 = 5.0;

fn edge(width: f64, height: f64, x: f64, y: f64) -> Option<WindowEdge> {
    let (left, right) = (x < EDGE, x >= width - EDGE);
    let (top, bottom) = (y < EDGE, y >= height - EDGE);
    Some(match (left, right, top, bottom) {
        (true, _, true, _) => WindowEdge::NorthWest,
        (_, true, true, _) => WindowEdge::NorthEast,
        (true, _, _, true) => WindowEdge::SouthWest,
        (_, true, _, true) => WindowEdge::SouthEast,
        (true, ..) => WindowEdge::West,
        (_, true, ..) => WindowEdge::East,
        (_, _, true, _) => WindowEdge::North,
        (_, _, _, true) => WindowEdge::South,
        _ => return None,
    })
}

/// The window has no frame of its own, so its edges are found by the pointer.
fn under_pointer(part: &WebView, x: f64, y: f64) -> Option<(gtk::Window, WindowEdge)> {
    let window = part.toplevel()?.downcast::<gtk::Window>().ok()?;
    if window.is_maximized() || !window.is_resizable() || window.window().is_some_and(|w| w.state().contains(gdk::WindowState::FULLSCREEN)) {
        return None;
    }
    let (x, y) = part.translate_coordinates(&window, x as i32, y as i32)?;
    let found = edge(f64::from(window.allocated_width()), f64::from(window.allocated_height()), f64::from(x), f64::from(y))?;
    Some((window, found))
}

fn resize_by_edges(part: &WebView) {
    part.add_events(gdk::EventMask::POINTER_MOTION_MASK | gdk::EventMask::BUTTON_PRESS_MASK);
    let shown = Rc::new(Cell::new(false));
    part.connect_motion_notify_event(move |part, event| {
        let (x, y) = event.position();
        let found = under_pointer(part, x, y);
        let Some(surface) = part.window() else { return Propagation::Proceed };
        let Some((_, found)) = found else {
            if shown.replace(false) {
                surface.set_cursor(None);
            }
            return Propagation::Proceed;
        };
        shown.set(true);
        let name = match found {
            WindowEdge::NorthWest | WindowEdge::SouthEast => "nwse-resize",
            WindowEdge::NorthEast | WindowEdge::SouthWest => "nesw-resize",
            WindowEdge::West | WindowEdge::East => "ew-resize",
            _ => "ns-resize",
        };
        surface.set_cursor(gdk::Cursor::from_name(&surface.display(), name).as_ref());
        Propagation::Stop
    });
    part.connect_button_press_event(|part, event| {
        let (x, y) = event.position();
        match under_pointer(part, x, y).filter(|_| event.button() == 1) {
            Some((window, found)) => {
                let (root_x, root_y) = event.root();
                window.begin_resize_drag(found, 1, root_x as i32, root_y as i32, event.time());
                Propagation::Stop
            }
            None => Propagation::Proceed,
        }
    });
}

/// Signs the browser name before the first request, allows what the site needs and opens it.
pub fn open_site(site: &Webview, target: Url) {
    let version = site.app_handle().package_info().version.to_string();
    let address = target.clone();
    let result = site.with_webview(move |platform| {
        let part = platform.inner();
        if let Some(settings) = WebViewExt::settings(&part) {
            let agent = SettingsExt::user_agent(&settings).map(|agent| agent.to_string()).unwrap_or_default();
            settings.set_user_agent(Some(format!("{agent} VVVionDesktop/{version}").trim()));
            settings.set_enable_media_stream(true);
            settings.set_enable_webrtc(true);
            settings.set_enable_encrypted_media(true);
            settings.set_media_playback_requires_user_gesture(false);
        }
        part.connect_permission_request(move |part, request| {
            let own = part.uri().and_then(|uri| Url::parse(&uri).ok()).is_some_and(|url| crate::nav::is_site(&url));
            if !own {
                request.deny();
            } else if let Some(media) = request.downcast_ref::<UserMediaPermissionRequest>() {
                let (sound, picture) = (media.is_for_audio_device(), media.is_for_video_device());
                if (sound || picture) && consent(part, sound, picture) {
                    request.allow();
                } else {
                    request.deny();
                }
            } else if request.is::<DeviceInfoPermissionRequest>() || request.is::<NotificationPermissionRequest>() || request.is::<PointerLockPermissionRequest>() {
                request.allow();
            } else {
                request.deny();
            }
            true
        });
        part.load_uri(address.as_str());
    });
    if let Err(error) = result {
        tracing::warn!("could not prepare the site: {error}");
        if let Err(error) = site.navigate(target) {
            tracing::warn!("could not open site: {error}");
        }
    }
}

thread_local! {
    /// The microphone and the camera: asked once in a session.
    static ALLOWED: Cell<(bool, bool)> = const { Cell::new((false, false)) };
}

fn consent(part: &WebView, sound: bool, picture: bool) -> bool {
    let known = ALLOWED.get();
    let (sound, picture) = (sound && !known.0, picture && !known.1);
    if !sound && !picture {
        return true;
    }
    let yes = ask(part, sound, picture);
    if yes {
        ALLOWED.set((known.0 || sound, known.1 || picture));
    }
    yes
}

/// The same question for the engine of calls, which does not go through the page. Runs on the main thread.
pub fn may_use(sound: bool, picture: bool) -> bool {
    let site = VIEW.with_borrow(|view| view.parts.iter().find(|(name, _)| *name == "site").map(|(_, part)| part.clone()));
    site.is_some_and(|site| consent(&site, sound, picture))
}

fn ask(part: &WebView, sound: bool, picture: bool) -> bool {
    let window = part.toplevel().and_then(|top| top.downcast::<gtk::Window>().ok());
    let what = match (sound, picture) {
        (true, true) => "микрофон и камеру",
        (false, true) => "камеру",
        _ => "микрофон",
    };
    let dialog = gtk::MessageDialog::new(window.as_ref(), gtk::DialogFlags::MODAL, gtk::MessageType::Question, gtk::ButtonsType::None, &format!("Разрешить VVVion Space использовать {what}?"));
    dialog.add_button("Не разрешать", gtk::ResponseType::Cancel);
    dialog.add_button("Разрешить", gtk::ResponseType::Accept);
    let answer = dialog.run();
    dialog.close();
    answer == gtk::ResponseType::Accept
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_have_the_same_places_as_on_windows() {
        let shape = Shape { native: false, sidebar: 216, top: 44 };
        let at = |part, shape| place(part, shape, 1000, 700);
        assert_eq!(at("titlebar", shape), (0, 0, 1000, 44));
        assert_eq!(at("shell", shape), (0, 44, 216, 656));
        assert_eq!(at("site", shape), (216, 44, 784, 656));
        let panel = Shape { native: true, ..shape };
        assert_eq!(at("shell", panel), (0, 44, 1000, 656), "a panel covers the site");
        assert_eq!(at("site", panel), at("site", shape), "the site stays, music plays on");
        assert_eq!(at("site", Shape { top: 0, ..shape }), (216, 0, 784, 700), "full screen");
        assert_eq!(place("site", shape, 0, 0), (216, 44, 1, 1), "never a negative size");
    }

    #[test]
    fn edges_and_corners() {
        assert_eq!(edge(900.0, 600.0, 450.0, 300.0), None);
        assert_eq!(edge(900.0, 600.0, 1.0, 1.0), Some(WindowEdge::NorthWest));
        assert_eq!(edge(900.0, 600.0, 899.0, 599.0), Some(WindowEdge::SouthEast));
        assert_eq!(edge(900.0, 600.0, 1.0, 599.0), Some(WindowEdge::SouthWest));
        assert_eq!(edge(900.0, 600.0, 899.0, 1.0), Some(WindowEdge::NorthEast));
        assert_eq!(edge(900.0, 600.0, 450.0, 0.0), Some(WindowEdge::North));
        assert_eq!(edge(900.0, 600.0, 450.0, 597.0), Some(WindowEdge::South));
        assert_eq!(edge(900.0, 600.0, 0.0, 300.0), Some(WindowEdge::West));
        assert_eq!(edge(900.0, 600.0, 896.0, 300.0), Some(WindowEdge::East));
    }
}
