mod addon;
mod auth;
mod autostart;
mod dac;
mod discord;
mod dsp;
mod hotkeys;
mod library;
mod logfile;
mod lyrics;
mod pcm;
mod scrobble;
mod proxy;
mod shell;
mod spectrum;
mod stream;
mod theme;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must be registered first: a second launch hands its arguments to this
        // instance and exits, instead of starting a second stream server and a
        // second DAC engine that would fight over the exclusive audio device.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.unminimize();
                let _ = main.show();
                let _ = main.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        // Signed updates from GitHub Releases (see docs/releasing.md).
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // Covers of local songs: a fixed address, unlike the stream server's port.
        .register_asynchronous_uri_scheme_protocol("ourart", |_ctx, request, responder| {
            std::thread::spawn(move || responder.respond(library::art_response(request.uri().path())));
        })
        .setup(|app| {
            logfile::init(app.handle());
            library::init(app.handle());
            auth::init(app.handle());
            stream::start();
            shell::setup(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            // This handler fires for every window (login, hidden logout, mini
            // player, ...). Only the main window matters for app lifetime.
            if window.label() != "main" {
                return;
            }
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    // Close-to-tray: hide and keep playing.
                    if shell::hide_instead_of_close(window.app_handle()) {
                        api.prevent_close();
                    }
                }
                tauri::WindowEvent::Destroyed => {
                    // The player lives in the main window; without it the tray
                    // and mini player would control nothing.
                    let _ = dac::dac_stop();
                    window.app_handle().exit(0);
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            auth::auth_signed_in,
            auth::auth_open_login,
            auth::auth_sign_out,
            proxy::proxy_fetch,
            stream::stream_port,
            stream::allow_stream_url,
            addon::addon_fetch,
            addon::addon_probe_stream,
            dac::dac_probe_device,
            dac::dac_state,
            dac::dac_play,
            dac::dac_pause,
            dac::dac_resume,
            dac::dac_seek,
            dac::dac_stop,
            dac::dac_set_volume,
            dac::audio_output_devices,
            dac::dac_set_output_device,
            dac::dac_queue_next,
            dac::dac_clear_next,
            theme::system_accent_color,
            dsp::dsp_set_eq,
            theme::set_window_material,
            lyrics::lyrics_fetch,
            scrobble::scrobble_http,
            discord::discord_state,
            discord::discord_connect,
            discord::discord_disconnect,
            discord::discord_set_enabled,
            discord::discord_set_presence,
            shell::shell_set_close_to_tray,
            shell::shell_show_main,
            shell::shell_ready,
            shell::shell_set_custom_title_bar,
            shell::shell_window,
            hotkeys::hotkeys_set,
            library::library_get,
            library::library_add_folder,
            library::library_remove_folder,
            library::library_rescan,
            logfile::log_write,
            logfile::log_read,
            logfile::system_info,
            autostart::autostart_get,
            autostart::autostart_set,
            shell::mini_player_toggle,
            shell::mini_player_command,
            shell::media_update,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                let _ = dac::dac_stop();
            }
        });
}
