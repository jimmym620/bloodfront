// No console window behind the game in Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    bloodfront_desktop::run()
}
