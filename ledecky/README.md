# Ledecky

Community task manager with pools, swimlanes, and kicks. Part of the nineandfour dev tool suite.

## Overview

Ledecky is a Kanban-style task manager where:
- **Pools** are boards for organizing work
- **Swimlanes** are columns (like "To Do", "In Progress", "Done")
- **Kicks** are tasks/cards that move through swimlanes

Access is controlled via Planet Nine nineum permissions - pool owners can grant access to collaborators.

## Features

- Create and manage task boards
- Drag-and-drop tasks between columns
- Labels, priorities, due dates, checklists
- Share pools via emojicode
- Collaborative editing with nineum permissions

## Quick Start

```bash
# Install dependencies
npm install

# Run in development mode
npm run dev

# Build for production
npm run build
```

## Permission Model

- **Pool Owners** (fd permission) - Can create pools and grant access
- **Pool Members** (fc permission) - Can view and edit pools

When you purchase Ledecky, you receive owner-level permissions and can invite collaborators.

## Tech Stack

- **Tauri** - Desktop app framework
- **Rust** - Backend logic
- **Planet Nine** - Auth (Fount) and storage (BDO)

## Screenshots

*Coming soon*

## License

MIT

## Part of nineandfour

nineandfour is a dev tool suite from Planet Nine.
