# Ledecky - Development Documentation

## Overview

Ledecky is a community task manager built as a Tauri desktop app. It's part of the nineandfour dev tool suite. Users create pools (boards) with swimlanes (columns) containing kicks (tasks). Access is controlled via nineum permissions through Fount, and data is stored in public BDOs.

**Location**: `/nineandfour/ledecky/`
**Status**: Initial Implementation (November 2025)

## Architecture

### Permission Model

```
ff - Galactic (galaxy owner)
fe - Admin (can grant any nineum)
fd - Pool Owner (Ledecky purchaser) - can create pools, grant pool access
fc - Pool Member - can view/edit pools they have access to
```

**Flavor** = 12-char hex identifying a specific pool

When a user purchases Ledecky:
1. They receive `fd` permission nineum with a unique flavor
2. They can create pools and grant `fc` permission to collaborators
3. Anyone with matching flavor nineum can access the pool

### Data Flow

```
User → Fount (auth/nineum) → Pool Keys BDO → Pool Data BDO
            ↓                      ↓              ↓
     Nineum grants access    Pool-specific   Pool data
                             cryptographic   (swimlanes,
                                 keys        kicks, etc.)
```

**Multi-User Collaboration Architecture:**
1. Each pool generates its own cryptographic keypair
2. Pool keys stored in a public BDO (anyone with UUID can read)
3. Pool metadata includes `keys_bdo_uuid` and `pool_pub_key`
4. All pool operations (create, update, etc.) use the pool's keys, not user keys
5. Security via nineum: Only users with proper nineum know the pool exists
6. Users with correct nineum can fetch pool keys and collaborate

### Tech Stack

- **Frontend**: Vanilla HTML/CSS/JS with Tauri global API
- **Backend**: Rust with Tauri
- **Auth**: Fount (nineum-based permissions)
- **Storage**: BDO (public JSON storage)
- **Crypto**: Sessionless (secp256k1 signatures)

## File Structure

```
nineandfour/ledecky/
├── package.json              # NPM config
├── src/                      # Frontend
│   ├── index.html           # Main HTML with templates
│   ├── styles.css           # Sci-fi themed CSS
│   └── main.js              # UI logic and Tauri commands
├── src-tauri/               # Rust backend
│   ├── Cargo.toml           # Rust dependencies
│   ├── tauri.conf.json      # Tauri configuration
│   └── src/
│       ├── lib.rs           # Tauri commands
│       ├── models.rs        # Data structures
│       ├── allyabase.rs     # Fount/BDO client wrappers
│       └── state.rs         # App state management
└── CLAUDE.md                # This file
```

## Data Models

### Pool

```rust
struct Pool {
    id: String,
    name: String,
    flavor: String,         // 12-char hex - nineum identifier
    bdo_uuid: String,       // BDO storage UUID (pool data)
    keys_bdo_uuid: String,  // BDO UUID storing pool's cryptographic keys
    pool_pub_key: String,   // Public key of the pool (for BDO operations)
    emojicode: Option<String>,  // For sharing
    created_at: i64,
    owner_pub_key: String,
}
```

### PoolKeys (stored in separate BDO)

```rust
struct PoolKeys {
    pool_id: String,
    flavor: String,
    private_key: String,  // Hex-encoded secp256k1 private key
    public_key: String,   // Hex-encoded secp256k1 public key
    created_at: i64,
}
```

### Swimlane

```rust
struct Swimlane {
    id: String,
    name: String,
    color: String,       // Hex color
    kicks: Vec<Kick>,
    position: usize,     // Sort order
}
```

### Kick

```rust
struct Kick {
    id: String,
    title: String,
    description: String,
    created_at: i64,
    updated_at: i64,
    created_by: String,  // pubKey
    labels: Vec<String>,
    assignees: Vec<String>,
    due_date: Option<i64>,
    priority: Priority,
    checklist: Vec<ChecklistItem>,
}
```

### PoolData (BDO content)

```rust
struct PoolData {
    pool: Pool,
    swimlanes: Vec<Swimlane>,
    labels: Vec<Label>,
    members: Vec<PoolMember>,
}
```

## Tauri Commands

| Command | Description |
|---------|-------------|
| `initialize` | Load/create keys, connect to Fount |
| `get_pools` | Get pools user has access to |
| `load_pool` | Load pool data from BDO |
| `save_pool` | Save pool data to BDO |
| `create_pool` | Create new pool (fd permission) |
| `add_swimlane` | Add column to pool |
| `add_kick` | Add task to swimlane |
| `update_kick` | Update task details |
| `move_kick` | Move task between swimlanes |
| `reorder_swimlanes` | Change column order |
| `grant_pool_access` | Grant fc permission to user |
| `get_pool_by_emojicode` | Load pool via share code |

## UI Features

- **Animated loading screen** with spinning rings
- **Dark sci-fi theme** with Planet Nine colors
- **Grid background** with glowing accents
- **Kanban board** with drag-and-drop
- **Kick cards** with labels, priority, due dates
- **Modal dialogs** for editing

## Allyabase Integration

### Fount Client

```rust
// Create user
fount.create_user().await

// Get user's nineum
fount.get_nineum(uuid).await

// Grant pool access
fount.grant_flavored_nineum(uuid, dest_uuid, flavor, "fc").await
```

### BDO Client

```rust
// Create pool BDO
bdo.create_user(&pool_data_json, true).await  // true = public

// Update pool
bdo.update_bdo(uuid, &pool_data_json, true).await

// Load pool
bdo.get_bdo(uuid).await

// Load by emojicode (for sharing)
bdo.get_bdo_by_emojicode(emojicode).await
```

## Development

### Setup

```bash
cd nineandfour/ledecky
npm install
```

### Run Development

```bash
npm run dev
# or
npm run tauri dev
```

### Build

```bash
npm run build
# or
npm run tauri build
```

### Local Storage

**User Keys** (for Fount auth):
- macOS: `~/Library/Application Support/app.planetnine.ledecky/keys.json`
- Windows: `%APPDATA%\app.planetnine.ledecky\keys.json`
- Linux: `~/.config/app.planetnine.ledecky/keys.json`

**Pools List** (persisted pool BDO UUIDs):
- macOS: `~/Library/Application Support/app.planetnine.ledecky/pools.json`
- Windows: `%APPDATA%\app.planetnine.ledecky\pools.json`
- Linux: `~/.config/app.planetnine.ledecky/pools.json`

**Pool Keys** (per-pool cryptographic keys):
- Stored in BDO (not local files)
- Each pool has a separate public BDO containing its keys
- Referenced by `keys_bdo_uuid` in pool metadata

## TODO

### Phase 1: Core Functionality
- [ ] Test Fount/BDO integration with real services
- [ ] Implement proper nineum permission checking
- [ ] Add pool sharing via emojicode
- [ ] Persist pools list locally

### Phase 2: UI Enhancements
- [ ] Swimlane drag reordering
- [ ] Kick checklist editing
- [ ] Label management
- [ ] Member management UI
- [ ] Real-time collaboration (polling or websockets)

### Phase 3: Features
- [ ] Kick comments
- [ ] Attachments
- [ ] Activity log
- [ ] Search/filter
- [ ] Keyboard shortcuts

### Phase 4: Polish
- [ ] Custom pool themes
- [ ] Notifications
- [ ] Offline mode with sync
- [ ] Export/import

## Related Services

- **Fount** - User auth and nineum permissions
- **BDO** - Pool data storage
- **Sessionless** - Cryptographic signatures

## Recent Updates

**November 24, 2025 - Multi-User Collaboration**
- Implemented pool-specific cryptographic keys for multi-user collaboration
- Each pool now generates and stores its own keypair in a public BDO
- Pool operations use pool keys instead of user keys, enabling true collaboration
- Security maintained via nineum permissions (only users with correct nineum can access)
- Added `PoolKeys` model and `keys_bdo_uuid`, `pool_pub_key` fields to `Pool`
- Updated all pool operations to fetch and use pool keys
- Added pools.json persistence to remember pools across app restarts

**November 22, 2025 - Initial Implementation**
- Tauri project setup with Rust backend and vanilla JS frontend
- Data models for Pool, Swimlane, Kick, and related structures
- UI with sci-fi theme and animated loading screen
- Allyabase integration stubs for Fount and BDO
