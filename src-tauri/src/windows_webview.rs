use tauri::{Manager, Webview};
use url::Url;
use webview2_com::{
    take_pwstr,
    Microsoft::Web::WebView2::Win32::{ICoreWebView2, ICoreWebView2Settings2},
};
use windows_core::{Interface, HSTRING, PWSTR};

fn append_desktop_user_agent(webview: &ICoreWebView2, version: &str) -> anyhow::Result<()> {
    // WebView2 owns the settings, and take_pwstr frees the returned COM allocation.
    unsafe {
        let settings: ICoreWebView2Settings2 = webview.Settings()?.cast()?;
        let mut original = PWSTR::null();
        settings.UserAgent(&mut original)?;
        let original = take_pwstr(original);
        let original = original.trim();
        anyhow::ensure!(!original.is_empty(), "WebView2 returned an empty User-Agent");
        let agent = HSTRING::from(format!("{original} VVVionDesktop/{version}"));
        settings.SetUserAgent(&agent)?;
    }
    Ok(())
}

pub fn navigate_site(site: &Webview, target: Url) {
    let version = site.app_handle().package_info().version.to_string();
    let initial_url = target.clone();
    let result = site.with_webview(move |platform| {
        // Tauri calls us on WebView2's UI thread. Configure and navigate
        // in the same callback so the first site request gets the suffix.
        let result = unsafe {
            platform.controller().CoreWebView2().and_then(|webview| {
                if let Err(error) = append_desktop_user_agent(&webview, &version) {
                    tracing::warn!("could not set desktop User-Agent: {error:#}");
                }
                webview.Navigate(&HSTRING::from(initial_url.as_str()))
            })
        };
        if let Err(error) = result {
            tracing::warn!("could not open site in WebView2: {error}");
        }
    });
    if let Err(error) = result {
        tracing::warn!("could not access WebView2 settings: {error}");
        if let Err(error) = site.navigate(target) {
            tracing::warn!("could not open site: {error}");
        }
    }
}
