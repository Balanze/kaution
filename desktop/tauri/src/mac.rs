//! What only a Mac has: notifications that open their case, the menu bar's own light or dark, and where an app may be run from.
use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread, DefinedClass, MainThreadMarker};
use objc2_app_kit::NSAppearanceCustomization;
use objc2_foundation::{NSError, NSString};
use objc2_user_notifications::*;
use std::sync::mpsc::channel;
use std::time::Duration;
use tauri::tray::TrayIcon;
use tauri::AppHandle;

/// The system throws when a program that is not in an app asks for this, as "cargo run" does.
fn center() -> Option<Retained<UNUserNotificationCenter>> {
    let in_an_app = std::env::current_exe().is_ok_and(|exe| exe.to_string_lossy().contains(".app/Contents/MacOS/"));
    in_an_app.then(UNUserNotificationCenter::currentNotificationCenter)
}

define_class!(
    #[unsafe(super(NSObject))]
    #[ivars = AppHandle]
    struct Clicks;

    unsafe impl NSObjectProtocol for Clicks {}

    unsafe impl UNUserNotificationCenterDelegate for Clicks {
        // Shown also while Kaution is the app in front
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn shown(&self, _: &UNUserNotificationCenter, _: &UNNotification, done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
            done.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn clicked(&self, _: &UNUserNotificationCenter, response: &UNNotificationResponse, done: &DynBlock<dyn Fn()>) {
            crate::asked(self.ivars(), &[response.notification().request().identifier().to_string()]);
            done.call(());
        }
    }
);

/// A click on a notification comes here, also when it is what started the app, if this is set before the app is ready.
pub fn hear_clicks(app: &AppHandle) {
    if let Some(center) = center() {
        let clicks: Retained<Clicks> = unsafe { msg_send![super(Clicks::alloc().set_ivars(app.clone())), init] };
        center.setDelegate(Some(ProtocolObject::from_ref(&*clicks)));
        std::mem::forget(clicks); // the system keeps no hold of it, and it is there as long as the app
    }
}

/// Asks you once whether Kaution may notify you; after that the system answers by itself. If not, it says why.
pub fn may_notify(then: impl Fn(Result<(), String>) + 'static) {
    match center() {
        Some(center) => {
            let answer = RcBlock::new(move |yes: Bool, error: *mut NSError| {
                let why = unsafe { error.as_ref() }.map_or_else(|| "it was not allowed".into(), |e| e.localizedDescription().to_string());
                then(if yes.as_bool() { Ok(()) } else { Err(why) });
            });
            center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound, &answer);
        }
        None => then(Err("it does not run from an app".into())),
    }
}

/// "Kaution --tell", run by the dashboard's program (notify.ts) with the words in its environment. They show as Kaution's own.
/// The link is the notification's name, so the same thing told again takes the place of the one before.
pub fn tell() -> i32 {
    const PATIENCE: Duration = Duration::from_secs(15);
    let said = |name: &str| NSString::from_str(&std::env::var(name).unwrap_or_default());
    let (sender, answer) = channel();
    may_notify(move |yes| {
        let _ = sender.send(yes);
    });
    if let Err(why) = answer.recv_timeout(PATIENCE).unwrap_or_else(|_| Err("it was not answered".into())) {
        eprintln!("Kaution may not show notifications: {why}. System Settings, Notifications changes that.");
        return 1;
    }
    let content = UNMutableNotificationContent::new();
    content.setTitle(&said("KAUTION_TITLE"));
    content.setBody(&said("KAUTION_BODY"));
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&said("KAUTION_LINK"), &content, None);
    let (sender, taken) = channel();
    let done = RcBlock::new(move |error: *mut NSError| drop(sender.send(unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string()))));
    if let Some(center) = center() {
        center.addNotificationRequest_withCompletionHandler(&request, Some(&done));
    }
    match taken.recv_timeout(PATIENCE) {
        Ok(None) => 0,
        why => {
            eprintln!("The notification was not taken: {}", why.ok().flatten().unwrap_or_else(|| "no answer".into()));
            1
        }
    }
}

/// The menu bar goes by the wallpaper, not by light or dark mode, so the icon itself is asked.
pub fn dark_menu_bar(icon: &TrayIcon) -> bool {
    let name = icon.with_inner_tray_icon(|icon| {
        let button = icon.ns_status_item()?.button(MainThreadMarker::new()?)?;
        Some(button.effectiveAppearance().name().to_string())
    });
    name.ok().flatten().is_some_and(|name| name.contains("Dark"))
}

/// Agents' connectors and the sign-in entries keep the path of the files in the app, so it has to be somewhere that stays. A disk
/// image goes away, and so does the hidden copy macOS runs for an app that was never moved.
pub fn must_move(exe: &std::path::Path) -> bool {
    exe.starts_with("/Volumes") || exe.components().any(|part| part.as_os_str() == "AppTranslocation")
}

#[cfg(test)]
mod tests {
    use super::must_move;
    use std::path::Path;

    #[test]
    fn runs_only_from_where_it_stays() {
        assert!(must_move(Path::new("/Volumes/Kaution/Kaution.app/Contents/MacOS/Kaution")));
        assert!(must_move(Path::new("/private/var/folders/x/T/AppTranslocation/1/d/Kaution.app/Contents/MacOS/Kaution")));
        assert!(!must_move(Path::new("/Applications/Kaution.app/Contents/MacOS/Kaution")));
    }
}
