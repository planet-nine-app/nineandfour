//! Allyabase client module - wraps Fount and BDO Rust SDKs
//!
//! Since we can't directly import the SDKs as local crates in Tauri,
//! we re-implement the essential functionality here using the same patterns.

use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sessionless::hex::IntoHex;
use sessionless::Sessionless;
use std::time::{SystemTime, UNIX_EPOCH};

const LEDECKY_HASH: &str = "ledecky";

// Permission levels for nineum
pub const PERMISSION_POOL_OWNER: &str = "fd";  // Can create pools, grant access
pub const PERMISSION_POOL_MEMBER: &str = "fc"; // Can view/edit pools

/// Fount client for user management and nineum operations
pub struct FountClient {
    base_url: String,
    client: Client,
    pub sessionless: Sessionless,
}

/// BDO client for pool data storage
pub struct BDOClient {
    base_url: String,
    client: Client,
    pub sessionless: Sessionless,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FountUser {
    pub pub_key: String,
    pub mp: u32,
    #[serde(rename = "maxMP")]
    pub max_mp: u32,
    pub uuid: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BDOUser {
    pub uuid: String,
    pub bdo: Value,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Nineum {
    pub nineum: Vec<NineumItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NineumItem {
    pub unique_id: String,
    pub galaxy: String,
    pub flavor: String,
    pub permission: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmojicodeResponse {
    pub emojicode: String,
    pub pub_key: String,
    pub bdo: Value,
    pub created_at: i64,
}

fn get_timestamp() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("Time went backwards")
        .as_millis()
        .to_string()
}

impl FountClient {
    pub fn new(base_url: Option<String>, sessionless: Sessionless) -> Self {
        FountClient {
            base_url: base_url.unwrap_or_else(|| "https://dev.fount.allyabase.com/".to_string()),
            client: Client::new(),
            sessionless,
        }
    }

    pub fn pub_key(&self) -> String {
        self.sessionless.public_key().to_hex()
    }

    pub async fn create_user(&self) -> Result<FountUser, Box<dyn std::error::Error + Send + Sync>> {
        let timestamp = get_timestamp();
        let pub_key = self.pub_key();
        let signature = self.sessionless.sign(&format!("{}{}", timestamp, pub_key)).to_hex();

        let payload = json!({
            "timestamp": timestamp,
            "pubKey": pub_key,
            "signature": signature
        });

        let url = format!("{}user/create", self.base_url);
        let res = self.client.put(&url).json(&payload).send().await?;
        let user: FountUser = res.json().await?;
        Ok(user)
    }

    pub async fn get_user_by_public_key(&self) -> Result<FountUser, Box<dyn std::error::Error + Send + Sync>> {
        let timestamp = get_timestamp();
        let pub_key = self.pub_key();
        let message = format!("{}{}", timestamp, pub_key);
        let signature = self.sessionless.sign(&message).to_hex();

        let url = format!(
            "{}user/pubKey/{}?timestamp={}&signature={}",
            self.base_url, pub_key, timestamp, signature
        );
        let res = self.client.get(&url).send().await?;
        let user: FountUser = res.json().await?;
        Ok(user)
    }

    /// Get a user by any public key (not just the current user's)
    pub async fn get_user_by_pub_key(&self, pub_key: &str) -> Result<FountUser, Box<dyn std::error::Error + Send + Sync>> {
        let timestamp = get_timestamp();
        let my_pub_key = self.pub_key();
        let message = format!("{}{}", timestamp, my_pub_key);
        let signature = self.sessionless.sign(&message).to_hex();

        let url = format!(
            "{}user/pubKey/{}?timestamp={}&signature={}",
            self.base_url, pub_key, timestamp, signature
        );
        let res = self.client.get(&url).send().await?;
        let user: FountUser = res.json().await?;
        Ok(user)
    }

    pub async fn get_nineum(&self, uuid: &str) -> Result<Vec<NineumItem>, Box<dyn std::error::Error + Send + Sync>> {
        let timestamp = get_timestamp();
        let message = format!("{}{}", timestamp, uuid);
        let signature = self.sessionless.sign(&message).to_hex();

        let url = format!(
            "{}user/{}/nineum?timestamp={}&signature={}",
            self.base_url, uuid, timestamp, signature
        );
        let res = self.client.get(&url).send().await?;
        let nineum: Nineum = res.json().await?;
        Ok(nineum.nineum)
    }

    /// Grant nineum with specific flavor and permission level
    /// Used to grant pool access to other users
    pub async fn grant_flavored_nineum(
        &self,
        uuid: &str,
        destination_uuid: &str,
        flavor: &str,
        permission: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let timestamp = get_timestamp();
        let message = format!("{}{}{}{}{}", timestamp, uuid, destination_uuid, flavor, permission);
        let signature = self.sessionless.sign(&message).to_hex();

        let payload = json!({
            "timestamp": timestamp,
            "uuid": uuid,
            "destinationUUID": destination_uuid,
            "flavor": flavor,
            "permission": permission,
            "signature": signature
        });

        let url = format!("{}user/{}/nineum", self.base_url, uuid);
        let res = self.client.put(&url).json(&payload).send().await?;

        if !res.status().is_success() {
            return Err(format!("Failed to grant nineum: {}", res.status()).into());
        }
        Ok(())
    }
}

impl BDOClient {
    pub fn new(base_url: Option<String>, sessionless: Sessionless) -> Self {
        BDOClient {
            base_url: base_url.unwrap_or_else(|| "https://dev.bdo.allyabase.com/".to_string()),
            client: Client::new(),
            sessionless,
        }
    }

    pub fn pub_key(&self) -> String {
        self.sessionless.public_key().to_hex()
    }

    pub async fn create_user(&self, bdo: &Value, is_public: bool) -> Result<BDOUser, Box<dyn std::error::Error + Send + Sync>> {
        let timestamp = get_timestamp();
        let pub_key = self.pub_key();
        let signature = self.sessionless.sign(&format!("{}{}{}", timestamp, pub_key, LEDECKY_HASH)).to_hex();

        let payload = json!({
            "timestamp": timestamp,
            "pubKey": pub_key,
            "hash": LEDECKY_HASH,
            "bdo": bdo,
            "public": is_public,
            "signature": signature
        });

        let url = format!("{}user/create", self.base_url);
        let res = self.client.put(&url).json(&payload).send().await?;
        let user: BDOUser = res.json().await?;
        Ok(user)
    }

    pub async fn update_bdo(&self, uuid: &str, bdo: &Value, is_public: bool) -> Result<BDOUser, Box<dyn std::error::Error + Send + Sync>> {
        let timestamp = get_timestamp();
        let message = format!("{}{}{}", timestamp, uuid, LEDECKY_HASH);
        let signature = self.sessionless.sign(&message).to_hex();

        let payload = json!({
            "timestamp": timestamp,
            "uuid": uuid,
            "hash": LEDECKY_HASH,
            "pubKey": self.pub_key(),
            "bdo": bdo,
            "public": is_public,
            "signature": signature
        });

        let url = format!("{}user/{}/bdo", self.base_url, uuid);
        let res = self.client.put(&url).json(&payload).send().await?;
        let user: BDOUser = res.json().await?;
        Ok(user)
    }

    pub async fn get_bdo(&self, uuid: &str) -> Result<BDOUser, Box<dyn std::error::Error + Send + Sync>> {
        let timestamp = get_timestamp();
        let message = format!("{}{}{}", timestamp, uuid, LEDECKY_HASH);
        let signature = self.sessionless.sign(&message).to_hex();

        let url = format!(
            "{}user/{}/bdo?timestamp={}&hash={}&signature={}",
            self.base_url, uuid, timestamp, LEDECKY_HASH, signature
        );
        let res = self.client.get(&url).send().await?;
        let user: BDOUser = res.json().await?;
        Ok(user)
    }

    pub async fn get_public_bdo(&self, uuid: &str, pub_key: &str) -> Result<BDOUser, Box<dyn std::error::Error + Send + Sync>> {
        let timestamp = get_timestamp();
        let message = format!("{}{}{}", timestamp, uuid, LEDECKY_HASH);
        let signature = self.sessionless.sign(&message).to_hex();

        let url = format!(
            "{}user/{}/bdo?timestamp={}&hash={}&signature={}&pubKey={}",
            self.base_url, uuid, timestamp, LEDECKY_HASH, signature, pub_key
        );
        let res = self.client.get(&url).send().await?;
        let user: BDOUser = res.json().await?;
        Ok(user)
    }

    pub async fn get_bdo_by_emojicode(&self, emojicode: &str) -> Result<EmojicodeResponse, Box<dyn std::error::Error + Send + Sync>> {
        let encoded = urlencoding::encode(emojicode);
        let url = format!("{}emoji/{}", self.base_url, encoded);
        let res = self.client.get(&url).send().await?;
        let response: EmojicodeResponse = res.json().await?;
        Ok(response)
    }
}

/// Generate a random 12-character hex flavor for a new pool
pub fn generate_pool_flavor() -> String {
    use rand::Rng;
    let mut rng = rand::thread_rng();
    let bytes: [u8; 6] = rng.gen();
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}
