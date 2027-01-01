fn main() {
    // The front end is embedded at compile time, which Tauri does not track by itself.
    println!("cargo:rerun-if-changed=../../web/dist");
    // `bundle.resources` ships this folder. It holds the native simulation in release builds, and is
    // empty otherwise, but Tauri needs it to exist.
    std::fs::create_dir_all("resources").expect("could not create resources/");
    tauri_build::build()
}
