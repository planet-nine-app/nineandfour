use serde::{Deserialize, Serialize};

/// A Kick is a task/card that lives in a swimlane
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Kick {
    pub id: String,
    pub description: String,
    pub created_at: i64,
    pub created_by: String,  // pubKey of creator
}

/// A Swimlane is a column in the pool (like "To Do", "In Progress", "Done")
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Swimlane {
    pub id: String,
    pub name: String,
    pub color: String,  // Hex color for the lane header
    pub kicks: Vec<Kick>,
    pub position: usize,
}

/// Pool metadata (stored separately from pool data for quick listing)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pool {
    pub id: String,
    pub name: String,
    pub flavor: String,  // 12-char hex - identifies this pool's nineum flavor
    pub bdo_uuid: String,  // UUID of the BDO storing this pool's data
    pub keys_bdo_uuid: String,  // UUID of the BDO storing pool's cryptographic keys
    pub pool_pub_key: String,  // Public key of the pool (for BDO operations)
    pub emojicode: Option<String>,  // For easy sharing
    pub created_at: i64,
    pub owner_pub_key: String,
}

/// Full pool data (the actual BDO content)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolData {
    pub pool: Pool,
    pub swimlanes: Vec<Swimlane>,
    pub labels: Vec<Label>,
    pub members: Vec<PoolMember>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Label {
    pub id: String,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolMember {
    pub pub_key: String,
    pub display_name: Option<String>,
    pub permission_level: String,  // "fd" = owner, "fc" = member
    pub joined_at: i64,
}

/// Nineum data structure for permission checking
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NineumPermission {
    pub unique_id: String,
    pub permission: String,  // "fd" or "fc"
    pub flavor: String,  // 12-char hex identifying the pool
}

/// Pool cryptographic keys (stored in a separate BDO, gated by nineum)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolKeys {
    pub pool_id: String,
    pub flavor: String,
    pub private_key: String,  // Hex-encoded private key
    pub public_key: String,   // Hex-encoded public key
    pub created_at: i64,
}

impl Kick {
    pub fn new(id: String, description: String, created_by: String) -> Self {
        let now = chrono_timestamp();
        Kick {
            id,
            description,
            created_at: now,
            created_by,
        }
    }
}

impl Swimlane {
    pub fn new(id: String, name: String, position: usize) -> Self {
        Swimlane {
            id,
            name,
            color: default_swimlane_color(position),
            kicks: Vec::new(),
            position,
        }
    }
}

impl Pool {
    pub fn new(id: String, name: String, flavor: String, bdo_uuid: String, keys_bdo_uuid: String, pool_pub_key: String, owner_pub_key: String) -> Self {
        Pool {
            id,
            name,
            flavor,
            bdo_uuid,
            keys_bdo_uuid,
            pool_pub_key,
            emojicode: None,
            created_at: chrono_timestamp(),
            owner_pub_key,
        }
    }
}

impl PoolData {
    pub fn new(pool: Pool) -> Self {
        // Create default swimlanes: Backlog, To Do, In Progress, Done
        let swimlanes = vec![
            Swimlane::new(uuid_v4(), "Backlog".to_string(), 0),
            Swimlane::new(uuid_v4(), "To Do".to_string(), 1),
            Swimlane::new(uuid_v4(), "In Progress".to_string(), 2),
            Swimlane::new(uuid_v4(), "Done".to_string(), 3),
        ];

        // Default labels
        let labels = vec![
            Label { id: uuid_v4(), name: "Bug".to_string(), color: "#ef4444".to_string() },
            Label { id: uuid_v4(), name: "Feature".to_string(), color: "#10b981".to_string() },
            Label { id: uuid_v4(), name: "Enhancement".to_string(), color: "#3b82f6".to_string() },
            Label { id: uuid_v4(), name: "Documentation".to_string(), color: "#8b5cf6".to_string() },
        ];

        let owner = PoolMember {
            pub_key: pool.owner_pub_key.clone(),
            display_name: None,
            permission_level: "fd".to_string(),
            joined_at: pool.created_at,
        };

        PoolData {
            pool,
            swimlanes,
            labels,
            members: vec![owner],
        }
    }
}

// Helper functions
fn chrono_timestamp() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("Time went backwards")
        .as_millis() as i64
}

fn uuid_v4() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn default_swimlane_color(position: usize) -> String {
    let colors = [
        "#6366f1",  // Indigo - Backlog
        "#3b82f6",  // Blue - To Do
        "#f59e0b",  // Amber - In Progress
        "#10b981",  // Green - Done
        "#8b5cf6",  // Purple
        "#ec4899",  // Pink
    ];
    colors[position % colors.len()].to_string()
}
