fn main() {
    // The front end is embedded at compile time, which Tauri does not track by itself.
    println!("cargo:rerun-if-changed=../../web/dist");
    tauri_build::build()
}
