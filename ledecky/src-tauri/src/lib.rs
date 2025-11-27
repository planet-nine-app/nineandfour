mod models;
mod allyabase;
mod state;

use models::{Pool, Swimlane, Kick, PoolData};
use state::AppState;
use tauri::{State, Emitter};
use tokio::sync::Mutex;

// Initialize app state
#[tauri::command]
async fn initialize(state: State<'_, Mutex<AppState>>) -> Result<serde_json::Value, String> {
    let mut app_state = state.lock().await;
    app_state.initialize().await.map_err(|e| e.to_string())
}

// Get user's pools (from their nineum flavors)
#[tauri::command]
async fn get_pools(state: State<'_, Mutex<AppState>>) -> Result<Vec<Pool>, String> {
    let app_state = state.lock().await;
    app_state.get_pools().await.map_err(|e| e.to_string())
}

// Load a specific pool's data from BDO
#[tauri::command]
async fn load_pool(bdo_uuid: String, state: State<'_, Mutex<AppState>>) -> Result<PoolData, String> {
    let app_state = state.lock().await;
    app_state.load_pool(&bdo_uuid).await.map_err(|e| e.to_string())
}

// Save pool data to BDO
#[tauri::command]
async fn save_pool(pool_data: PoolData, state: State<'_, Mutex<AppState>>) -> Result<(), String> {
    let app_state = state.lock().await;
    app_state.save_pool(&pool_data).await.map_err(|e| e.to_string())
}

// Create a new pool (requires fd permission)
#[tauri::command]
async fn create_pool(name: String, state: State<'_, Mutex<AppState>>) -> Result<Pool, String> {
    let mut app_state = state.lock().await;
    app_state.create_pool(&name).await.map_err(|e| e.to_string())
}

// Add swimlane to pool
#[tauri::command]
async fn add_swimlane(bdo_uuid: String, name: String, state: State<'_, Mutex<AppState>>) -> Result<Swimlane, String> {
    let app_state = state.lock().await;
    app_state.add_swimlane(&bdo_uuid, &name).await.map_err(|e| e.to_string())
}

// Add kick to swimlane
#[tauri::command]
async fn add_kick(
    bdo_uuid: String,
    swimlane_id: String,
    description: String,
    state: State<'_, Mutex<AppState>>
) -> Result<Kick, String> {
    let app_state = state.lock().await;
    app_state.add_kick(&bdo_uuid, &swimlane_id, &description).await.map_err(|e| e.to_string())
}

// Update kick
#[tauri::command]
async fn update_kick(
    bdo_uuid: String,
    swimlane_id: String,
    kick: Kick,
    state: State<'_, Mutex<AppState>>
) -> Result<(), String> {
    let app_state = state.lock().await;
    app_state.update_kick(&bdo_uuid, &swimlane_id, &kick).await.map_err(|e| e.to_string())
}

// Move kick between swimlanes
#[tauri::command]
async fn move_kick(
    bdo_uuid: String,
    kick_id: String,
    from_swimlane: String,
    to_swimlane: String,
    position: usize,
    state: State<'_, Mutex<AppState>>
) -> Result<(), String> {
    let app_state = state.lock().await;
    app_state.move_kick(&bdo_uuid, &kick_id, &from_swimlane, &to_swimlane, position)
        .await
        .map_err(|e| e.to_string())
}

// Reorder swimlanes
#[tauri::command]
async fn reorder_swimlanes(
    bdo_uuid: String,
    swimlane_ids: Vec<String>,
    state: State<'_, Mutex<AppState>>
) -> Result<(), String> {
    let app_state = state.lock().await;
    app_state.reorder_swimlanes(&bdo_uuid, &swimlane_ids).await.map_err(|e| e.to_string())
}

// Grant pool access to another user (requires fd permission)
// Accepts pubKey and looks up the UUID automatically
#[tauri::command]
async fn grant_pool_access(
    bdo_uuid: String,
    recipient_pub_key: String,
    state: State<'_, Mutex<AppState>>
) -> Result<(), String> {
    let app_state = state.lock().await;
    app_state.grant_pool_access(&bdo_uuid, &recipient_pub_key).await.map_err(|e| e.to_string())
}

// Get pool by emojicode (for sharing)
#[tauri::command]
async fn get_pool_by_emojicode(
    emojicode: String,
    state: State<'_, Mutex<AppState>>
) -> Result<PoolData, String> {
    let app_state = state.lock().await;
    app_state.get_pool_by_emojicode(&emojicode).await.map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_deep_link::init())
        .manage(Mutex::new(AppState::new()))
        .setup(|app| {
            // Handle deep link URLs (ledecky://pool/{bdo_uuid})
            use tauri_plugin_deep_link::DeepLinkExt;

            app.deep_link().register_all()?;

            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    let url_str = url.as_str();
                    // Parse the URL: ledecky://pool/{bdo_uuid}
                    if let Some(pool_part) = url_str.strip_prefix("ledecky://pool/") {
                        let bdo_uuid = pool_part.trim_end_matches('/').to_string();
                        // Emit event to frontend to load this pool
                        let _ = handle.emit("deep-link-pool", bdo_uuid);
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            initialize,
            get_pools,
            load_pool,
            save_pool,
            create_pool,
            add_swimlane,
            add_kick,
            update_kick,
            move_kick,
            reorder_swimlanes,
            grant_pool_access,
            get_pool_by_emojicode
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
