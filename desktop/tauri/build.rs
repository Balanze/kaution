// Names the app's own commands, so each window gets only those its file in capabilities/ gives it. The dashboard's window gets none.
fn main() {
    let commands = tauri_build::AppManifest::new().commands(&["now", "act", "fit"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands)).expect("the app's settings could not be read");
}
