//! Application state management
//!
//! Handles user authentication, pool management, and BDO operations

use crate::allyabase::{
    BDOClient, FountClient, generate_pool_flavor,
    PERMISSION_POOL_MEMBER, PERMISSION_POOL_OWNER,
};
use crate::models::{Kick, Pool, PoolData, PoolKeys, Swimlane};
use serde_json::{json, Value};
use sessionless::Sessionless;
use sessionless::hex::IntoHex;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

pub struct AppState {
    // Store private key as hex string, recreate Sessionless when needed
    private_key_hex: Option<String>,
    user_uuid: Option<String>,
    pub_key: Option<String>,
    // Cache of loaded pools
    pools_cache: HashMap<String, PoolData>,
    // Map of flavor -> pool_id for quick lookup
    flavor_to_pool: HashMap<String, String>,
    // Base URLs
    fount_base_url: String,
    bdo_base_url: String,
}

impl AppState {
    pub fn new() -> Self {
        AppState {
            private_key_hex: None,
            user_uuid: None,
            pub_key: None,
            pools_cache: HashMap::new(),
            flavor_to_pool: HashMap::new(),
            fount_base_url: "https://dev.fount.allyabase.com/".to_string(),
            bdo_base_url: "https://dev.bdo.allyabase.com/".to_string(),
        }
    }

    /// Create a Sessionless instance from stored private key
    fn get_sessionless(&self) -> Result<Sessionless, Box<dyn std::error::Error + Send + Sync>> {
        let private_key_hex = self.private_key_hex.as_ref().ok_or("Not initialized")?;

        // Convert hex string back to bytes and create Sessionless
        let bytes = hex::decode(private_key_hex)?;
        let private_key = secp256k1::SecretKey::from_slice(&bytes)?;
        Ok(Sessionless::from_private_key(private_key))
    }

    fn create_fount_client(&self) -> Result<FountClient, Box<dyn std::error::Error + Send + Sync>> {
        let sessionless = self.get_sessionless()?;
        Ok(FountClient::new(Some(self.fount_base_url.clone()), sessionless))
    }

    fn create_bdo_client(&self) -> Result<BDOClient, Box<dyn std::error::Error + Send + Sync>> {
        let sessionless = self.get_sessionless()?;
        Ok(BDOClient::new(Some(self.bdo_base_url.clone()), sessionless))
    }

    fn create_bdo_client_with_pool_keys(&self, pool_keys: &PoolKeys) -> Result<BDOClient, Box<dyn std::error::Error + Send + Sync>> {
        // Create Sessionless from pool's private key
        let bytes = hex::decode(&pool_keys.private_key)?;
        let private_key = secp256k1::SecretKey::from_slice(&bytes)?;
        let sessionless = Sessionless::from_private_key(private_key);
        Ok(BDOClient::new(Some(self.bdo_base_url.clone()), sessionless))
    }

    /// Initialize the app - load or create keys, connect to Fount
    pub async fn initialize(&mut self) -> Result<Value, Box<dyn std::error::Error + Send + Sync>> {
        // Load or create sessionless keys
        let (private_key_hex, pub_key) = self.load_or_create_keys()?;

        self.private_key_hex = Some(private_key_hex);
        self.pub_key = Some(pub_key.clone());

        // Create clients
        let fount = self.create_fount_client()?;

        // Try to get existing user, create if not found
        let user = match fount.get_user_by_public_key().await {
            Ok(user) => user,
            Err(_) => fount.create_user().await?,
        };

        self.user_uuid = Some(user.uuid.clone());

        Ok(json!({
            "uuid": user.uuid,
            "pubKey": pub_key,
            "mp": user.mp,
            "maxMP": user.max_mp
        }))
    }

    /// Get all pools the user has access to (based on their nineum)
    pub async fn get_pools(&self) -> Result<Vec<Pool>, Box<dyn std::error::Error + Send + Sync>> {
        // Load from local pools list file
        let pools_list = self.load_pools_list()?;
        let mut pools = Vec::new();

        // Load each pool's metadata from BDO
        let bdo = self.create_bdo_client()?;
        for bdo_uuid in pools_list {
            match bdo.get_bdo(&bdo_uuid).await {
                Ok(bdo_user) => {
                    if let Ok(pool_data) = serde_json::from_value::<PoolData>(bdo_user.bdo) {
                        pools.push(pool_data.pool);
                    }
                }
                Err(e) => {
                    eprintln!("Failed to load pool {}: {}", bdo_uuid, e);
                    // Continue loading other pools even if one fails
                }
            }
        }

        Ok(pools)
    }

    /// Load a pool's full data from BDO
    /// bdo_uuid is the BDO storage UUID (not the internal pool ID)
    pub async fn load_pool(&self, bdo_uuid: &str) -> Result<PoolData, Box<dyn std::error::Error + Send + Sync>> {
        let bdo = self.create_bdo_client()?;

        // Always fetch fresh from BDO to ensure we have latest data
        let bdo_user = bdo.get_bdo(bdo_uuid).await?;
        let pool_data: PoolData = serde_json::from_value(bdo_user.bdo)?;

        // Add to pools list if not already there (handles shared pools)
        let _ = self.add_to_pools_list(bdo_uuid);

        Ok(pool_data)
    }

    /// Fetch pool keys from pool keys BDO
    async fn fetch_pool_keys(&self, keys_bdo_uuid: &str, pool_pub_key: &str) -> Result<PoolKeys, Box<dyn std::error::Error + Send + Sync>> {
        let bdo = self.create_bdo_client()?;

        // Fetch public pool keys BDO
        let keys_bdo_user = bdo.get_public_bdo(keys_bdo_uuid, pool_pub_key).await?;
        let pool_keys: PoolKeys = serde_json::from_value(keys_bdo_user.bdo)?;

        Ok(pool_keys)
    }

    /// Save pool data to BDO (using pool's keys, not user's keys)
    pub async fn save_pool(&self, pool_data: &PoolData) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        // Fetch pool keys
        let pool_keys = self.fetch_pool_keys(&pool_data.pool.keys_bdo_uuid, &pool_data.pool.pool_pub_key).await?;

        // Create BDO client with pool keys
        let pool_bdo_client = self.create_bdo_client_with_pool_keys(&pool_keys)?;

        let bdo_value = serde_json::to_value(pool_data)?;
        pool_bdo_client.update_bdo(&pool_data.pool.bdo_uuid, &bdo_value, true).await?;

        Ok(())
    }

    /// Create a new pool (requires fd permission level nineum)
    pub async fn create_pool(&mut self, name: &str) -> Result<Pool, Box<dyn std::error::Error + Send + Sync>> {
        let user_pub_key = self.pub_key.as_ref().ok_or("Not initialized")?.clone();
        let pool_id = uuid::Uuid::new_v4().to_string();
        let flavor = generate_pool_flavor();

        // Step 1: Generate pool-specific cryptographic keys
        let pool_sessionless = Sessionless::new();
        let pool_private_key = pool_sessionless.private_key().secret_bytes().into_hex();
        let pool_pub_key = pool_sessionless.public_key().to_hex();

        let pool_keys = PoolKeys {
            pool_id: pool_id.clone(),
            flavor: flavor.clone(),
            private_key: pool_private_key,
            public_key: pool_pub_key.clone(),
            created_at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis() as i64,
        };

        // Step 2: Create pool keys BDO (public, anyone can read with UUID)
        let pool_bdo_client = self.create_bdo_client_with_pool_keys(&pool_keys)?;
        let keys_value = serde_json::to_value(&pool_keys)?;
        let keys_bdo_user = pool_bdo_client.create_user(&keys_value, true).await?;

        // Step 3: Create pool metadata
        let pool = Pool::new(
            pool_id.clone(),
            name.to_string(),
            flavor.clone(),
            String::new(), // Will be set after pool data BDO creation
            keys_bdo_user.uuid.clone(),
            pool_pub_key.clone(),
            user_pub_key,
        );

        // Step 4: Create full pool data with default swimlanes
        let mut pool_data = PoolData::new(pool);

        // Step 5: Create pool data BDO (using pool keys, not user keys)
        let pool_data_value = serde_json::to_value(&pool_data)?;
        let pool_data_bdo_user = pool_bdo_client.create_user(&pool_data_value, true).await?;

        // Step 6: Update pool with pool data BDO UUID
        pool_data.pool.bdo_uuid = pool_data_bdo_user.uuid.clone();

        // Step 7: Update pool data BDO with the UUID
        let updated_pool_data_value = serde_json::to_value(&pool_data)?;
        pool_bdo_client.update_bdo(&pool_data_bdo_user.uuid, &updated_pool_data_value, true).await?;

        // Step 8: Grant creator fd (owner) nineum
        let fount = self.create_fount_client()?;
        let user_uuid = self.user_uuid.as_ref().ok_or("Not initialized")?.clone();
        fount.grant_flavored_nineum(&user_uuid, &user_uuid, &flavor, PERMISSION_POOL_OWNER).await?;

        // Step 9: Cache and persist
        self.pools_cache.insert(pool_id.clone(), pool_data.clone());
        self.flavor_to_pool.insert(flavor, pool_id);
        self.add_to_pools_list(&pool_data_bdo_user.uuid)?;

        Ok(pool_data.pool)
    }

    /// Add a new swimlane to a pool
    pub async fn add_swimlane(&self, bdo_uuid: &str, name: &str) -> Result<Swimlane, Box<dyn std::error::Error + Send + Sync>> {
        let mut pool_data = self.load_pool(bdo_uuid).await?;

        let position = pool_data.swimlanes.len();
        let swimlane = Swimlane::new(
            uuid::Uuid::new_v4().to_string(),
            name.to_string(),
            position,
        );

        pool_data.swimlanes.push(swimlane.clone());
        self.save_pool(&pool_data).await?;

        Ok(swimlane)
    }

    /// Add a new kick to a swimlane
    pub async fn add_kick(
        &self,
        bdo_uuid: &str,
        swimlane_id: &str,
        description: &str,
    ) -> Result<Kick, Box<dyn std::error::Error + Send + Sync>> {
        let mut pool_data = self.load_pool(bdo_uuid).await?;
        let pub_key = self.pub_key.as_ref().ok_or("Not initialized")?.clone();

        let kick = Kick::new(
            uuid::Uuid::new_v4().to_string(),
            description.to_string(),
            pub_key,
        );

        // Find swimlane and add kick
        let swimlane = pool_data
            .swimlanes
            .iter_mut()
            .find(|s| s.id == swimlane_id)
            .ok_or("Swimlane not found")?;

        swimlane.kicks.push(kick.clone());
        self.save_pool(&pool_data).await?;

        Ok(kick)
    }

    /// Update a kick
    pub async fn update_kick(
        &self,
        bdo_uuid: &str,
        swimlane_id: &str,
        kick: &Kick,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut pool_data = self.load_pool(bdo_uuid).await?;

        let swimlane = pool_data
            .swimlanes
            .iter_mut()
            .find(|s| s.id == swimlane_id)
            .ok_or("Swimlane not found")?;

        let kick_idx = swimlane
            .kicks
            .iter()
            .position(|k| k.id == kick.id)
            .ok_or("Kick not found")?;

        swimlane.kicks[kick_idx] = kick.clone();
        self.save_pool(&pool_data).await?;

        Ok(())
    }

    /// Move a kick between swimlanes
    pub async fn move_kick(
        &self,
        bdo_uuid: &str,
        kick_id: &str,
        from_swimlane: &str,
        to_swimlane: &str,
        position: usize,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut pool_data = self.load_pool(bdo_uuid).await?;

        // Remove kick from source swimlane
        let from_lane = pool_data
            .swimlanes
            .iter_mut()
            .find(|s| s.id == from_swimlane)
            .ok_or("Source swimlane not found")?;

        let kick_idx = from_lane
            .kicks
            .iter()
            .position(|k| k.id == kick_id)
            .ok_or("Kick not found")?;

        let kick = from_lane.kicks.remove(kick_idx);

        // Add kick to destination swimlane
        let to_lane = pool_data
            .swimlanes
            .iter_mut()
            .find(|s| s.id == to_swimlane)
            .ok_or("Destination swimlane not found")?;

        let insert_pos = position.min(to_lane.kicks.len());
        to_lane.kicks.insert(insert_pos, kick);

        self.save_pool(&pool_data).await?;

        Ok(())
    }

    /// Reorder swimlanes
    pub async fn reorder_swimlanes(
        &self,
        bdo_uuid: &str,
        swimlane_ids: &[String],
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut pool_data = self.load_pool(bdo_uuid).await?;

        // Create new order based on provided IDs
        let mut reordered = Vec::new();
        for (pos, id) in swimlane_ids.iter().enumerate() {
            if let Some(mut swimlane) = pool_data.swimlanes.iter().find(|s| &s.id == id).cloned() {
                swimlane.position = pos;
                reordered.push(swimlane);
            }
        }

        pool_data.swimlanes = reordered;
        self.save_pool(&pool_data).await?;

        Ok(())
    }

    /// Grant pool access to another user (owner only)
    /// Accepts either a UUID or pubKey - will auto-detect and convert
    pub async fn grant_pool_access(
        &self,
        bdo_uuid: &str,
        recipient_pub_key: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let fount = self.create_fount_client()?;
        let uuid = self.user_uuid.as_ref().ok_or("Not initialized")?.clone();

        // Look up recipient's UUID by their pubKey
        let recipient_user = fount.get_user_by_pub_key(recipient_pub_key).await?;
        let recipient_uuid = recipient_user.uuid;

        // Load pool to get flavor
        let pool_data = self.load_pool(bdo_uuid).await?;

        // Grant fc (member) permission with pool's flavor
        fount
            .grant_flavored_nineum(&uuid, &recipient_uuid, &pool_data.pool.flavor, PERMISSION_POOL_MEMBER)
            .await?;

        Ok(())
    }

    /// Get pool by emojicode (for sharing)
    pub async fn get_pool_by_emojicode(
        &self,
        emojicode: &str,
    ) -> Result<PoolData, Box<dyn std::error::Error + Send + Sync>> {
        let bdo = self.create_bdo_client()?;

        let response = bdo.get_bdo_by_emojicode(emojicode).await?;
        let pool_data: PoolData = serde_json::from_value(response.bdo)?;

        Ok(pool_data)
    }

    // ========== Private helper methods ==========

    fn load_or_create_keys(&self) -> Result<(String, String), Box<dyn std::error::Error + Send + Sync>> {
        let keys_path = self.get_keys_path()?;

        if keys_path.exists() {
            // Load existing keys
            let keys_json = fs::read_to_string(&keys_path)?;
            let keys: serde_json::Value = serde_json::from_str(&keys_json)?;

            let private_key_hex = keys["privateKey"]
                .as_str()
                .ok_or("Invalid keys file")?
                .to_string();

            let pub_key = keys["publicKey"]
                .as_str()
                .ok_or("Invalid keys file")?
                .to_string();

            Ok((private_key_hex, pub_key))
        } else {
            // Create new keys
            let sessionless = Sessionless::new();

            // Get private key as hex
            let private_key_hex = sessionless.private_key().secret_bytes().into_hex();
            let pub_key = sessionless.public_key().to_hex();

            // Save keys
            let keys_dir = keys_path.parent().ok_or("Invalid keys path")?;
            fs::create_dir_all(keys_dir)?;

            let keys_json = json!({
                "privateKey": private_key_hex,
                "publicKey": pub_key
            });

            fs::write(&keys_path, serde_json::to_string_pretty(&keys_json)?)?;

            Ok((private_key_hex, pub_key))
        }
    }

    fn get_keys_path(&self) -> Result<PathBuf, Box<dyn std::error::Error + Send + Sync>> {
        let proj_dirs = directories::ProjectDirs::from("app", "planetnine", "ledecky")
            .ok_or("Could not determine config directory")?;

        Ok(proj_dirs.config_dir().join("keys.json"))
    }

    fn get_pools_list_path(&self) -> Result<PathBuf, Box<dyn std::error::Error + Send + Sync>> {
        let proj_dirs = directories::ProjectDirs::from("app", "planetnine", "ledecky")
            .ok_or("Could not determine config directory")?;

        Ok(proj_dirs.config_dir().join("pools.json"))
    }

    fn load_pools_list(&self) -> Result<Vec<String>, Box<dyn std::error::Error + Send + Sync>> {
        let pools_path = self.get_pools_list_path()?;

        if pools_path.exists() {
            let pools_json = fs::read_to_string(&pools_path)?;
            let pools: Vec<String> = serde_json::from_str(&pools_json)?;
            Ok(pools)
        } else {
            Ok(Vec::new())
        }
    }

    fn add_to_pools_list(&self, bdo_uuid: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut pools = self.load_pools_list()?;

        // Don't add duplicates
        if !pools.contains(&bdo_uuid.to_string()) {
            pools.push(bdo_uuid.to_string());

            let pools_path = self.get_pools_list_path()?;
            let pools_dir = pools_path.parent().ok_or("Invalid pools path")?;
            fs::create_dir_all(pools_dir)?;

            fs::write(&pools_path, serde_json::to_string_pretty(&pools)?)?;
        }

        Ok(())
    }
}
