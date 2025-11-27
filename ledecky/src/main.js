// Ledecky - Community Task Manager
const { invoke } = window.__TAURI__.core;

// Default swimlane colors
const SWIMLANE_COLORS = [
    { color: '#10b981', dark: '#059669' },  // Green (Backlog)
    { color: '#3b82f6', dark: '#2563eb' },  // Blue (To Do)
    { color: '#f59e0b', dark: '#d97706' },  // Amber (In Progress)
    { color: '#8b5cf6', dark: '#7c3aed' },  // Purple (Done)
    { color: '#ec4899', dark: '#db2777' },  // Pink
    { color: '#06b6d4', dark: '#0891b2' },  // Cyan
    { color: '#ef4444', dark: '#dc2626' },  // Red
    { color: '#84cc16', dark: '#65a30d' },  // Lime
];

// State
let currentPool = null;
let currentPoolData = null;
let pools = [];
let draggedKick = null;
let draggedFromSwimlane = null;
let draggedElement = null;
let addKickSwimlaneId = null;
let addKickSwimlaneName = null;

// Swimlane drag state
let draggedSwimlane = null;
let draggedSwimlaneElement = null;

// Pending BDO sync queue for retry with exponential backoff
let pendingSyncs = [];
let syncInProgress = false;

// Queue a BDO sync operation with retry
function queueBdoSync(operation, params, maxRetries = 3) {
    pendingSyncs.push({ operation, params, retries: 0, maxRetries });
    processSyncQueue();
}

async function processSyncQueue() {
    if (syncInProgress || pendingSyncs.length === 0) return;

    syncInProgress = true;
    const sync = pendingSyncs[0];

    try {
        await invoke(sync.operation, sync.params);
        console.log(`BDO sync complete: ${sync.operation}`);
        pendingSyncs.shift(); // Remove successful sync
    } catch (error) {
        console.error(`BDO sync failed (attempt ${sync.retries + 1}):`, error);
        sync.retries++;

        if (sync.retries >= sync.maxRetries) {
            console.error(`BDO sync abandoned after ${sync.maxRetries} attempts:`, sync.operation);
            pendingSyncs.shift(); // Remove failed sync
            // Could show a toast notification here
        } else {
            // Exponential backoff: 1s, 2s, 4s
            const delay = Math.pow(2, sync.retries) * 1000;
            console.log(`Retrying in ${delay}ms...`);
            setTimeout(() => {
                syncInProgress = false;
                processSyncQueue();
            }, delay);
            return;
        }
    }

    syncInProgress = false;
    processSyncQueue(); // Process next in queue
}

// DOM Elements
const loadingScreen = document.getElementById('loading-screen');
const mainApp = document.getElementById('main-app');
const poolSelect = document.getElementById('pool-select');
const userMp = document.getElementById('user-mp');
const emptyState = document.getElementById('empty-state');
const swimlanesContainer = document.getElementById('swimlanes-container');

// Use mouseup on document to detect drops since native drag events don't work in Tauri
document.addEventListener('mouseup', (e) => {
    if (!draggedKick || !draggedFromSwimlane) return;

    console.log('=== MOUSE UP (drop attempt) ===');

    // Find the swimlane-kicks container under the cursor
    const container = e.target.closest('.swimlane-kicks');
    if (!container) {
        console.log('Not dropped on swimlane-kicks, target:', e.target.className);
        return;
    }

    const kickId = draggedKick;
    const fromSwimlane = draggedFromSwimlane;
    const element = draggedElement;
    const toSwimlane = container.dataset.swimlaneId;

    console.log('Drop detected:', { kickId, fromSwimlane, toSwimlane });

    if (fromSwimlane === toSwimlane) {
        console.log('Same swimlane, no move needed');
        return;
    }

    // Calculate position
    const cards = Array.from(container.querySelectorAll('.kick-card-wrapper:not(.dragging)'));
    let position = cards.length;

    for (let i = 0; i < cards.length; i++) {
        const rect = cards[i].getBoundingClientRect();
        if (e.clientY < rect.top + rect.height / 2) {
            position = i;
            break;
        }
    }

    // Get the colors for animation
    const toSwimlaneEl = container.closest('.swimlane');
    const newColor = toSwimlaneEl.dataset.swimlaneColor;
    const newColorDark = toSwimlaneEl.dataset.swimlaneColorDark;

    console.log('Moving kick:', {
        bdoUuid: currentPool.bdoUuid,
        kickId: kickId,
        fromSwimlane: fromSwimlane,
        toSwimlane: toSwimlane,
        position: position
    });

    // Perform the move
    invoke('move_kick', {
        bdoUuid: currentPool.bdoUuid,
        kickId: kickId,
        fromSwimlane: fromSwimlane,
        toSwimlane: toSwimlane,
        position: position
    }).then(result => {
        console.log('Move kick result:', result);

        // Animate the color transition before reload
        if (element && fromSwimlane !== toSwimlane) {
            element.style.setProperty('--swimlane-color', newColor);
            element.style.setProperty('--swimlane-color-dark', newColorDark);
            element.classList.add('color-transitioning');

            setTimeout(() => {
                loadPool(currentPool.bdoUuid);
            }, 300);
        } else {
            loadPool(currentPool.bdoUuid);
        }
    }).catch(error => {
        console.error('Failed to move kick:', error);
    });
});

// Initialize app
window.addEventListener('DOMContentLoaded', async () => {
    try {
        const userInfo = await invoke('initialize');
        console.log('Initialized:', userInfo);

        // Update UI with user info
        userMp.textContent = `MP: ${userInfo.mp}/${userInfo.maxMP}`;

        // Load user's pools
        await loadPools();

        // Hide loading, show app
        loadingScreen.classList.add('hidden');
        mainApp.classList.remove('hidden');

        // Listen for deep link pool events
        window.__TAURI__.event.listen('deep-link-pool', async (event) => {
            const bdoUuid = event.payload;
            console.log('Deep link pool:', bdoUuid);

            // Load the pool
            try {
                await loadPool(bdoUuid);
                // Update selector
                poolSelect.value = bdoUuid;
            } catch (error) {
                console.error('Failed to load deep-linked pool:', error);
                alert('Failed to load pool. Make sure you have access to this pool.');
            }
        });
    } catch (error) {
        console.error('Failed to initialize:', error);
        document.querySelector('.loader-text').textContent = 'Failed to connect. Please try again.';
    }
});

// Load pools from user's nineum
async function loadPools() {
    try {
        pools = await invoke('get_pools');
        updatePoolSelector();
        await updatePoolsDashboard();
    } catch (error) {
        console.error('Failed to load pools:', error);
    }
}

// Update pool selector dropdown
function updatePoolSelector() {
    poolSelect.innerHTML = '<option value="">Select a Pool...</option>';

    pools.forEach(pool => {
        const option = document.createElement('option');
        option.value = pool.bdoUuid;  // Use BDO UUID for loading
        option.textContent = pool.name;
        poolSelect.appendChild(option);
    });
}

// Update pools dashboard
async function updatePoolsDashboard() {
    const dashboard = document.getElementById('pools-dashboard');
    const grid = document.getElementById('pools-grid');

    if (pools.length === 0) {
        dashboard.classList.add('hidden');
        return;
    }

    dashboard.classList.remove('hidden');
    grid.innerHTML = '';

    // Load data for each pool and create mini-cards
    for (const pool of pools) {
        try {
            const poolData = await invoke('load_pool', { bdoUuid: pool.bdoUuid });
            const miniCard = createPoolMiniCard(poolData);
            grid.appendChild(miniCard);
        } catch (error) {
            console.error(`Failed to load pool ${pool.name}:`, error);
        }
    }
}

// Create a pool mini-card
function createPoolMiniCard(poolData) {
    const template = document.getElementById('pool-mini-card-template');
    const clone = template.content.cloneNode(true);
    const card = clone.querySelector('.pool-mini-card');
    const pool = poolData.pool;

    card.dataset.poolUuid = pool.bdoUuid;

    // Pool name and total kicks
    const totalKicks = poolData.swimlanes.reduce((sum, lane) => sum + lane.kicks.length, 0);
    card.querySelector('.pool-mini-name').textContent = pool.name;
    card.querySelector('.pool-mini-total').textContent = `${totalKicks} kicks`;

    // Swimlanes overview
    const swimlanesContainer = card.querySelector('.pool-mini-swimlanes');
    poolData.swimlanes
        .sort((a, b) => a.position - b.position)
        .slice(0, 4) // Show max 4 swimlanes
        .forEach((swimlane, index) => {
            const swimlaneEl = document.createElement('div');
            swimlaneEl.className = 'pool-mini-swimlane';

            const colorBar = document.createElement('div');
            colorBar.className = 'pool-mini-swimlane-color';
            const swimlaneColor = getSwimlaneColor(index);
            colorBar.style.background = swimlaneColor.color;

            const nameEl = document.createElement('div');
            nameEl.className = 'pool-mini-swimlane-name';
            nameEl.textContent = swimlane.name;

            const countEl = document.createElement('div');
            countEl.className = 'pool-mini-swimlane-count';
            countEl.textContent = swimlane.kicks.length;

            swimlaneEl.appendChild(colorBar);
            swimlaneEl.appendChild(nameEl);
            swimlaneEl.appendChild(countEl);
            swimlanesContainer.appendChild(swimlaneEl);
        });

    // Activity (last updated)
    const activityEl = card.querySelector('.pool-mini-activity');
    if (pool.createdAt) {
        const date = new Date(pool.createdAt);
        const now = new Date();
        const diffDays = Math.floor((now - date) / (1000 * 60 * 60 * 24));

        if (diffDays === 0) {
            activityEl.textContent = 'Created today';
        } else if (diffDays === 1) {
            activityEl.textContent = 'Created yesterday';
        } else if (diffDays < 7) {
            activityEl.textContent = `Created ${diffDays}d ago`;
        } else {
            activityEl.textContent = date.toLocaleDateString();
        }
    }

    // Open button
    const openBtn = card.querySelector('.pool-mini-open-btn');
    openBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        poolSelect.value = pool.bdoUuid;
        loadPool(pool.bdoUuid);
    });

    // Click anywhere on card to open
    card.addEventListener('click', () => {
        poolSelect.value = pool.bdoUuid;
        loadPool(pool.bdoUuid);
    });

    return card;
}

// Toggle dashboard collapse
document.getElementById('toggle-dashboard').addEventListener('click', () => {
    const dashboard = document.getElementById('pools-dashboard');
    dashboard.classList.toggle('collapsed');

    const icon = document.querySelector('.toggle-icon');
    const button = document.getElementById('toggle-dashboard');
    if (dashboard.classList.contains('collapsed')) {
        button.innerHTML = '<span class="toggle-icon">▶</span> Expand';
    } else {
        button.innerHTML = '<span class="toggle-icon">▼</span> Collapse';
    }
});

// Pool selection change
poolSelect.addEventListener('change', async (e) => {
    const bdoUuid = e.target.value;
    if (bdoUuid) {
        await loadPool(bdoUuid);
    } else {
        currentPool = null;
        currentPoolData = null;
        showEmptyState();
    }
});

// Load a specific pool using its BDO UUID
async function loadPool(bdoUuid) {
    try {
        currentPoolData = await invoke('load_pool', { bdoUuid });
        currentPool = currentPoolData.pool;
        renderSwimlanes();
    } catch (error) {
        console.error('Failed to load pool:', error);
    }
}

// Show empty state
function showEmptyState() {
    emptyState.classList.remove('hidden');
    swimlanesContainer.classList.add('hidden');
}

// Get swimlane color by index
function getSwimlaneColor(index) {
    return SWIMLANE_COLORS[index % SWIMLANE_COLORS.length];
}

// Render swimlanes
function renderSwimlanes() {
    emptyState.classList.add('hidden');
    swimlanesContainer.classList.remove('hidden');
    swimlanesContainer.innerHTML = '';

    const template = document.getElementById('swimlane-template');

    currentPoolData.swimlanes
        .sort((a, b) => a.position - b.position)
        .forEach((swimlane, index) => {
            const clone = template.content.cloneNode(true);
            const swimlaneEl = clone.querySelector('.swimlane');
            const swimlaneColor = getSwimlaneColor(index);

            swimlaneEl.dataset.swimlaneId = swimlane.id;
            swimlaneEl.dataset.swimlaneColor = swimlaneColor.color;
            swimlaneEl.dataset.swimlaneColorDark = swimlaneColor.dark;

            // Make swimlane draggable for reordering
            swimlaneEl.draggable = true;
            swimlaneEl.addEventListener('dragstart', handleSwimlaneDragStart);
            swimlaneEl.addEventListener('dragend', handleSwimlaneDragEnd);
            swimlaneEl.addEventListener('dragover', handleSwimlaneDragOver);
            swimlaneEl.addEventListener('drop', handleSwimlaneDrop);

            const titleEl = swimlaneEl.querySelector('.swimlane-title');
            titleEl.textContent = swimlane.name;
            titleEl.style.cursor = 'grab';
            titleEl.title = 'Drag to reorder, click to edit';

            // Make swimlane title editable on click (but not during drag)
            titleEl.addEventListener('click', (e) => {
                if (!swimlaneEl.classList.contains('swimlane-dragging')) {
                    openEditSwimlaneModal(swimlane.id, swimlane.name);
                }
            });

            swimlaneEl.querySelector('.swimlane-color').style.background = swimlaneColor.color;
            swimlaneEl.querySelector('.swimlane-count').textContent = swimlane.kicks.length;

            const kicksContainer = swimlaneEl.querySelector('.swimlane-kicks');
            kicksContainer.dataset.swimlaneId = swimlane.id;

            // Render kicks
            swimlane.kicks.forEach(kick => {
                kicksContainer.appendChild(createKickCard(kick, swimlaneColor));
            });

            // Add kick button - opens modal
            swimlaneEl.querySelector('.add-kick-btn').addEventListener('click', () => {
                openAddKickModal(swimlane.id, swimlane.name);
            });

            swimlanesContainer.appendChild(clone);
        });

    // Add drag and drop events using event delegation on the container
    // Remove old listeners first to prevent duplicates
    swimlanesContainer.removeEventListener('dragover', handleDragOverDelegated);
    swimlanesContainer.removeEventListener('drop', handleDropDelegated);
    swimlanesContainer.removeEventListener('dragleave', handleDragLeaveDelegated);

    swimlanesContainer.addEventListener('dragover', handleDragOverDelegated);
    swimlanesContainer.addEventListener('drop', handleDropDelegated);
    swimlanesContainer.addEventListener('dragleave', handleDragLeaveDelegated);
    console.log('Attached delegated drag events to swimlanesContainer');

    // Add "Add Swimlane" button
    const addLaneBtn = document.createElement('button');
    addLaneBtn.className = 'btn btn-ghost';
    addLaneBtn.style.cssText = 'flex: 0 0 auto; height: fit-content; margin-top: 16px;';
    addLaneBtn.textContent = '+ Add Swimlane';
    addLaneBtn.addEventListener('click', () => openModal('new-swimlane-modal'));
    swimlanesContainer.appendChild(addLaneBtn);
}

// Create kick card element with gradient border
function createKickCard(kick, swimlaneColor) {
    const template = document.getElementById('kick-template');
    const clone = template.content.cloneNode(true);
    const wrapper = clone.querySelector('.kick-card-wrapper');
    const card = wrapper.querySelector('.kick-card');

    wrapper.dataset.kickId = kick.id;

    // Set swimlane color CSS variables for gradient border
    wrapper.style.setProperty('--swimlane-color', swimlaneColor.color);
    wrapper.style.setProperty('--swimlane-color-dark', swimlaneColor.dark);

    // Just show description
    card.querySelector('.kick-description').textContent = kick.description;

    // Click to open share modal
    wrapper.addEventListener('click', (e) => {
        if (!wrapper.classList.contains('dragging')) {
            openKickShareModal(kick);
        }
    });

    // Drag events
    wrapper.addEventListener('dragstart', handleDragStart);
    wrapper.addEventListener('dragend', handleDragEnd);

    return wrapper;
}

// Drag and drop handlers
function handleDragStart(e) {
    console.log('=== DRAG START ===', e.target.dataset.kickId);
    draggedKick = e.target.dataset.kickId;
    draggedFromSwimlane = e.target.closest('.swimlane-kicks').dataset.swimlaneId;
    draggedElement = e.target;

    console.log('Drag state set:', { draggedKick, draggedFromSwimlane });
    e.target.classList.add('dragging');

    // Set drag image
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', draggedKick);
}

function handleDragEnd(e) {
    console.log('=== DRAG END ===');
    e.target.classList.remove('dragging');

    // Try to find the drop target - use the element under the cursor
    // Get all elements at the drop point
    const dropX = e.clientX;
    const dropY = e.clientY;

    console.log('Drop coordinates:', { dropX, dropY });

    // Find swimlane-kicks container at drop location
    // First try elementsFromPoint directly
    let elementsAtPoint = document.elementsFromPoint(dropX, dropY);
    let container = elementsAtPoint.find(el => el.classList.contains('swimlane-kicks'));

    // If not found, try to find the closest swimlane by X coordinate
    // This handles edge cases where cursor is between swimlanes or on swimlane edges
    if (!container) {
        const swimlanes = document.querySelectorAll('.swimlane');
        let closestSwimlane = null;
        let closestDistance = Infinity;

        swimlanes.forEach(swimlane => {
            const rect = swimlane.getBoundingClientRect();
            // Check if dropY is within the swimlane's vertical bounds
            if (dropY >= rect.top && dropY <= rect.bottom) {
                // Calculate horizontal distance to swimlane center
                const centerX = rect.left + rect.width / 2;
                const distance = Math.abs(dropX - centerX);

                // Also check if we're within the swimlane's horizontal bounds
                if (dropX >= rect.left && dropX <= rect.right) {
                    closestSwimlane = swimlane;
                    closestDistance = 0;
                } else if (distance < closestDistance) {
                    closestSwimlane = swimlane;
                    closestDistance = distance;
                }
            }
        });

        if (closestSwimlane && closestDistance < 100) { // Within 100px of a swimlane
            container = closestSwimlane.querySelector('.swimlane-kicks');
            console.log('Found swimlane via proximity search:', closestSwimlane.dataset.swimlaneId);
        }
    }

    if (container && draggedKick && draggedFromSwimlane) {
        const toSwimlane = container.dataset.swimlaneId;
        console.log('Found drop target swimlane:', toSwimlane);

        // Calculate position
        const cards = Array.from(container.querySelectorAll('.kick-card-wrapper:not(.dragging)'));
        let position = cards.length;

        for (let i = 0; i < cards.length; i++) {
            const rect = cards[i].getBoundingClientRect();
            if (dropY < rect.top + rect.height / 2) {
                position = i;
                break;
            }
        }

        // Get the colors for animation
        const toSwimlaneEl = container.closest('.swimlane');
        const newColor = toSwimlaneEl.dataset.swimlaneColor;
        const newColorDark = toSwimlaneEl.dataset.swimlaneColorDark;

        const kickId = draggedKick;
        const fromSwimlane = draggedFromSwimlane;
        const element = draggedElement;

        // Skip if same swimlane and same position
        if (fromSwimlane === toSwimlane) {
            console.log('Same swimlane, no move needed');
            return;
        }

        console.log('Moving kick from dragend:', {
            bdoUuid: currentPool.bdoUuid,
            kickId,
            fromSwimlane,
            toSwimlane,
            position
        });

        // OPTIMISTIC UI: Move the element immediately in the DOM
        element.classList.remove('dragging');

        // Animate the color transition
        element.style.setProperty('--swimlane-color', newColor);
        element.style.setProperty('--swimlane-color-dark', newColorDark);
        element.classList.add('color-transitioning');

        // Insert at the correct position in the target container
        if (position < cards.length) {
            container.insertBefore(element, cards[position]);
        } else {
            container.appendChild(element);
        }

        // Update swimlane counts in the UI
        const fromSwimlaneEl = document.querySelector(`.swimlane[data-swimlane-id="${fromSwimlane}"]`);
        const fromCount = fromSwimlaneEl.querySelector('.swimlane-count');
        const toCount = toSwimlaneEl.querySelector('.swimlane-count');
        fromCount.textContent = parseInt(fromCount.textContent) - 1;
        toCount.textContent = parseInt(toCount.textContent) + 1;

        // Update local state immediately
        const fromLane = currentPoolData.swimlanes.find(s => s.id === fromSwimlane);
        const toLane = currentPoolData.swimlanes.find(s => s.id === toSwimlane);
        const kickIndex = fromLane.kicks.findIndex(k => k.id === kickId);

        if (kickIndex > -1) {
            const [kick] = fromLane.kicks.splice(kickIndex, 1);
            toLane.kicks.splice(position, 0, kick);
        }

        // Queue BDO sync with exponential backoff retry
        queueBdoSync('move_kick', {
            bdoUuid: currentPool.bdoUuid,
            kickId: kickId,
            fromSwimlane: fromSwimlane,
            toSwimlane: toSwimlane,
            position: position
        });
    } else {
        console.log('No valid drop target found', {
            container: !!container,
            draggedKick,
            draggedFromSwimlane
        });
    }

    // Clear drag state
    draggedKick = null;
    draggedFromSwimlane = null;
    draggedElement = null;

    // Remove all drop indicators
    document.querySelectorAll('.drop-indicator').forEach(el => el.remove());
    document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
}

// Delegated drag handlers - find the swimlane-kicks from event target
function handleDragOverDelegated(e) {
    const container = e.target.closest('.swimlane-kicks');
    if (!container) return;

    console.log('=== DRAG OVER (delegated) ===');
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';

    container.classList.add('drag-over');

    // Remove existing drop indicators
    container.querySelectorAll('.drop-indicator').forEach(el => el.remove());

    // Add drop indicator at insertion point
    const cards = Array.from(container.querySelectorAll('.kick-card-wrapper:not(.dragging)'));
    let insertBefore = null;

    for (const card of cards) {
        const rect = card.getBoundingClientRect();
        if (e.clientY < rect.top + rect.height / 2) {
            insertBefore = card;
            break;
        }
    }

    const indicator = document.createElement('div');
    indicator.className = 'drop-indicator';

    if (insertBefore) {
        container.insertBefore(indicator, insertBefore);
    } else {
        container.appendChild(indicator);
    }
}

function handleDragLeaveDelegated(e) {
    const container = e.target.closest('.swimlane-kicks');
    if (!container) return;

    // Only remove if actually leaving the container
    if (!container.contains(e.relatedTarget)) {
        container.classList.remove('drag-over');
        container.querySelectorAll('.drop-indicator').forEach(el => el.remove());
    }
}

function handleDropDelegated(e) {
    const container = e.target.closest('.swimlane-kicks');
    if (!container) {
        console.log('Drop not on swimlane-kicks');
        return;
    }

    console.log('=== DROP EVENT FIRED (delegated) ===');
    e.preventDefault();

    container.classList.remove('drag-over');
    container.querySelectorAll('.drop-indicator').forEach(el => el.remove());

    // Capture values immediately before any async work (dragend clears them)
    const kickId = draggedKick;
    const fromSwimlane = draggedFromSwimlane;
    const element = draggedElement;
    const toSwimlane = container.dataset.swimlaneId;

    console.log('Drop detected:', { kickId, fromSwimlane, toSwimlane });
    if (!kickId || !fromSwimlane) {
        console.log('No dragged kick or swimlane, aborting');
        return;
    }

    // Calculate position
    const cards = Array.from(container.querySelectorAll('.kick-card-wrapper:not(.dragging)'));
    let position = cards.length;

    for (let i = 0; i < cards.length; i++) {
        const rect = cards[i].getBoundingClientRect();
        if (e.clientY < rect.top + rect.height / 2) {
            position = i;
            break;
        }
    }

    // Get the colors for animation
    const toSwimlaneEl = container.closest('.swimlane');
    const newColor = toSwimlaneEl.dataset.swimlaneColor;
    const newColorDark = toSwimlaneEl.dataset.swimlaneColorDark;

    console.log('Moving kick:', {
        bdoUuid: currentPool.bdoUuid,
        kickId: kickId,
        fromSwimlane: fromSwimlane,
        toSwimlane: toSwimlane,
        position: position
    });

    // Perform the move
    invoke('move_kick', {
        bdoUuid: currentPool.bdoUuid,
        kickId: kickId,
        fromSwimlane: fromSwimlane,
        toSwimlane: toSwimlane,
        position: position
    }).then(result => {
        console.log('Move kick result:', result);

        // Animate the color transition before reload
        if (element && fromSwimlane !== toSwimlane) {
            element.style.setProperty('--swimlane-color', newColor);
            element.style.setProperty('--swimlane-color-dark', newColorDark);
            element.classList.add('color-transitioning');

            // Wait for animation then reload
            setTimeout(() => {
                loadPool(currentPool.bdoUuid);
            }, 300);
        } else {
            loadPool(currentPool.bdoUuid);
        }
    }).catch(error => {
        console.error('Failed to move kick:', error);
    });
}

// ============ SWIMLANE DRAG AND DROP ============

function handleSwimlaneDragStart(e) {
    // Only start swimlane drag if dragging from header area (not kick cards)
    const target = e.target.closest('.swimlane');
    if (!target) return;

    // Check if we're dragging a kick card - if so, let that take precedence
    if (e.target.closest('.kick-card-wrapper')) {
        return;
    }

    console.log('=== SWIMLANE DRAG START ===', target.dataset.swimlaneId);

    draggedSwimlane = target.dataset.swimlaneId;
    draggedSwimlaneElement = target;

    target.classList.add('swimlane-dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/swimlane', draggedSwimlane);

    // Add visual indicator
    setTimeout(() => {
        target.style.opacity = '0.5';
    }, 0);
}

function handleSwimlaneDragEnd(e) {
    console.log('=== SWIMLANE DRAG END ===');

    const target = e.target.closest('.swimlane');
    if (target) {
        target.classList.remove('swimlane-dragging');
        target.style.opacity = '1';
    }

    // Remove all drop indicators
    document.querySelectorAll('.swimlane-drop-indicator').forEach(el => el.remove());
    document.querySelectorAll('.swimlane.drop-target').forEach(el => el.classList.remove('drop-target'));

    // Handle drop via dragend (more reliable in Tauri WebView)
    if (draggedSwimlane && draggedSwimlaneElement) {
        const dropX = e.clientX;
        const swimlanes = Array.from(document.querySelectorAll('.swimlane:not(.swimlane-dragging)'));

        let insertBeforeId = null;
        for (const swimlane of swimlanes) {
            const rect = swimlane.getBoundingClientRect();
            const centerX = rect.left + rect.width / 2;
            if (dropX < centerX) {
                insertBeforeId = swimlane.dataset.swimlaneId;
                break;
            }
        }

        // Calculate new order
        const currentOrder = currentPoolData.swimlanes.map(s => s.id);
        const fromIndex = currentOrder.indexOf(draggedSwimlane);
        const toIndex = insertBeforeId
            ? currentOrder.indexOf(insertBeforeId)
            : currentOrder.length;

        if (fromIndex !== -1 && fromIndex !== toIndex && fromIndex !== toIndex - 1) {
            // Remove from current position
            currentOrder.splice(fromIndex, 1);

            // Insert at new position (adjust if moved forward)
            const adjustedToIndex = fromIndex < toIndex ? toIndex - 1 : toIndex;
            currentOrder.splice(adjustedToIndex, 0, draggedSwimlane);

            console.log('New swimlane order:', currentOrder);

            // Reorder in DOM immediately (optimistic UI)
            const container = document.getElementById('swimlanes-container');
            const swimlaneElements = new Map();
            container.querySelectorAll('.swimlane').forEach(el => {
                swimlaneElements.set(el.dataset.swimlaneId, el);
            });

            // Reorder elements
            currentOrder.forEach((id, index) => {
                const el = swimlaneElements.get(id);
                if (el) {
                    container.insertBefore(el, container.children[index]);
                }
            });

            // Update local state
            currentPoolData.swimlanes.forEach(s => {
                s.position = currentOrder.indexOf(s.id);
            });
            currentPoolData.swimlanes.sort((a, b) => a.position - b.position);

            // Update swimlane colors after reorder
            currentPoolData.swimlanes.forEach((swimlane, index) => {
                const el = swimlaneElements.get(swimlane.id);
                if (el) {
                    const color = getSwimlaneColor(index);
                    el.dataset.swimlaneColor = color.color;
                    el.dataset.swimlaneColorDark = color.dark;
                    el.querySelector('.swimlane-color').style.background = color.color;

                    // Update kick card colors in this swimlane
                    el.querySelectorAll('.kick-card-wrapper').forEach(kick => {
                        kick.style.setProperty('--swimlane-color', color.color);
                        kick.style.setProperty('--swimlane-color-dark', color.dark);
                    });
                }
            });

            // Sync to BDO
            queueBdoSync('reorder_swimlanes', {
                bdoUuid: currentPool.bdoUuid,
                swimlaneIds: currentOrder
            });
        }
    }

    // Clear state
    draggedSwimlane = null;
    draggedSwimlaneElement = null;
}

function handleSwimlaneDragOver(e) {
    // Only handle swimlane drag, not kick drag
    if (!draggedSwimlane) return;

    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';

    const target = e.target.closest('.swimlane');
    if (!target || target.dataset.swimlaneId === draggedSwimlane) return;

    // Remove existing indicators
    document.querySelectorAll('.swimlane-drop-indicator').forEach(el => el.remove());

    // Add drop indicator
    const rect = target.getBoundingClientRect();
    const indicator = document.createElement('div');
    indicator.className = 'swimlane-drop-indicator';

    if (e.clientX < rect.left + rect.width / 2) {
        target.parentElement.insertBefore(indicator, target);
    } else {
        target.parentElement.insertBefore(indicator, target.nextSibling);
    }
}

function handleSwimlaneDrop(e) {
    // Drop is handled in dragend for better Tauri WebView compatibility
    e.preventDefault();
}

// Legacy handlers (kept for reference but not used)
function handleDragOver(e) {
    console.log('=== DRAG OVER ===');
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';

    const container = e.currentTarget;
    container.classList.add('drag-over');

    // Remove existing drop indicators
    container.querySelectorAll('.drop-indicator').forEach(el => el.remove());

    // Add drop indicator at insertion point
    const cards = Array.from(container.querySelectorAll('.kick-card-wrapper:not(.dragging)'));
    let insertBefore = null;

    for (const card of cards) {
        const rect = card.getBoundingClientRect();
        if (e.clientY < rect.top + rect.height / 2) {
            insertBefore = card;
            break;
        }
    }

    const indicator = document.createElement('div');
    indicator.className = 'drop-indicator';

    if (insertBefore) {
        container.insertBefore(indicator, insertBefore);
    } else {
        container.appendChild(indicator);
    }
}

function handleDragLeave(e) {
    // Only remove if actually leaving the container
    if (!e.currentTarget.contains(e.relatedTarget)) {
        e.currentTarget.classList.remove('drag-over');
        e.currentTarget.querySelectorAll('.drop-indicator').forEach(el => el.remove());
    }
}

async function handleDrop(e) {
    console.log('=== DROP EVENT FIRED ===');
    e.preventDefault();
    e.stopPropagation();
    const container = e.currentTarget;
    container.classList.remove('drag-over');
    container.querySelectorAll('.drop-indicator').forEach(el => el.remove());

    // Capture values immediately before any async work (dragend clears them)
    const kickId = draggedKick;
    const fromSwimlane = draggedFromSwimlane;
    const element = draggedElement;
    const toSwimlane = container.dataset.swimlaneId;

    console.log('Drop detected:', { kickId, fromSwimlane, toSwimlane });
    if (!kickId || !fromSwimlane) {
        console.log('No dragged kick or swimlane, aborting');
        return;
    }

    // Calculate position
    const cards = Array.from(container.querySelectorAll('.kick-card-wrapper:not(.dragging)'));
    let position = cards.length;

    for (let i = 0; i < cards.length; i++) {
        const rect = cards[i].getBoundingClientRect();
        if (e.clientY < rect.top + rect.height / 2) {
            position = i;
            break;
        }
    }

    // Get the colors for animation
    const toSwimlaneEl = container.closest('.swimlane');
    const newColor = toSwimlaneEl.dataset.swimlaneColor;
    const newColorDark = toSwimlaneEl.dataset.swimlaneColorDark;

    console.log('Moving kick:', {
        bdoUuid: currentPool.bdoUuid,
        kickId: kickId,
        fromSwimlane: fromSwimlane,
        toSwimlane: toSwimlane,
        position: position
    });

    try {
        const result = await invoke('move_kick', {
            bdoUuid: currentPool.bdoUuid,
            kickId: kickId,
            fromSwimlane: fromSwimlane,
            toSwimlane: toSwimlane,
            position: position
        });
        console.log('Move kick result:', result);

        // Animate the color transition before reload
        if (element && fromSwimlane !== toSwimlane) {
            element.style.setProperty('--swimlane-color', newColor);
            element.style.setProperty('--swimlane-color-dark', newColorDark);
            element.classList.add('color-transitioning');

            // Wait for animation then reload
            setTimeout(async () => {
                await loadPool(currentPool.bdoUuid);
            }, 300);
        } else {
            await loadPool(currentPool.bdoUuid);
        }
    } catch (error) {
        console.error('Failed to move kick:', error);
    }
}

// Modal functions
function openModal(modalId) {
    const modal = document.getElementById(modalId);
    modal.classList.remove('hidden');

    // Focus first input
    setTimeout(() => {
        const firstInput = modal.querySelector('input:not([type="hidden"]), textarea');
        if (firstInput) firstInput.focus();
    }, 100);
}

window.closeModal = function(modalId) {
    document.getElementById(modalId).classList.add('hidden');
}

// Close modal on backdrop click
document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
    backdrop.addEventListener('click', () => {
        backdrop.closest('.modal').classList.add('hidden');
    });
});

// Close modal on Escape key
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        document.querySelectorAll('.modal:not(.hidden)').forEach(modal => {
            modal.classList.add('hidden');
        });
    }
});

// New Pool Modal
document.getElementById('new-pool-btn').addEventListener('click', () => openModal('new-pool-modal'));
document.getElementById('create-first-pool').addEventListener('click', () => openModal('new-pool-modal'));

document.getElementById('new-pool-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('pool-name').value;

    try {
        const pool = await invoke('create_pool', { name });
        pools.push(pool);
        updatePoolSelector();
        await updatePoolsDashboard();
        poolSelect.value = pool.bdoUuid;
        await loadPool(pool.bdoUuid);
        closeModal('new-pool-modal');
        document.getElementById('pool-name').value = '';
    } catch (error) {
        console.error('Failed to create pool:', error);
        alert('Failed to create pool: ' + error);
    }
});

// New Swimlane Modal
document.getElementById('new-swimlane-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('swimlane-name').value;

    try {
        await invoke('add_swimlane', {
            bdoUuid: currentPool.bdoUuid,
            name: name
        });
        await loadPool(currentPool.bdoUuid);
        closeModal('new-swimlane-modal');
        document.getElementById('swimlane-name').value = '';
    } catch (error) {
        console.error('Failed to add swimlane:', error);
    }
});

// Add Kick Modal
function openAddKickModal(swimlaneId, swimlaneName) {
    addKickSwimlaneId = swimlaneId;
    addKickSwimlaneName = swimlaneName;

    // Set swimlane name in modal
    document.getElementById('new-kick-swimlane-name').textContent = swimlaneName;

    // Clear form
    document.getElementById('new-kick-description').value = '';

    openModal('new-kick-modal');
}

document.getElementById('new-kick-form').addEventListener('submit', async (e) => {
    e.preventDefault();

    const description = document.getElementById('new-kick-description').value.trim();
    if (!description) return;

    try {
        console.log('Adding kick:', { bdoUuid: currentPool.bdoUuid, swimlaneId: addKickSwimlaneId, description });

        const kick = await invoke('add_kick', {
            bdoUuid: currentPool.bdoUuid,
            swimlaneId: addKickSwimlaneId,
            description: description
        });

        console.log('Kick added:', kick);

        await loadPool(currentPool.bdoUuid);
        closeModal('new-kick-modal');
    } catch (error) {
        console.error('Failed to add kick:', error);
        alert('Failed to add kick: ' + error);
    }
});

// Kick Share Modal
function openKickShareModal(kick) {
    // Show description
    document.getElementById('kick-description-display').textContent = kick.description;

    // Generate share link with pool and kick ID
    const shareLink = `ledecky://pool/${currentPool.bdoUuid}/kick/${kick.id}`;
    document.getElementById('kick-share-link').value = shareLink;

    openModal('kick-modal');
}

// Copy kick link button
document.getElementById('copy-kick-link-btn').addEventListener('click', async () => {
    const { writeText } = window.__TAURI__.clipboard;
    const linkInput = document.getElementById('kick-share-link');

    try {
        await writeText(linkInput.value);
        const originalText = document.getElementById('copy-kick-link-btn').textContent;
        document.getElementById('copy-kick-link-btn').textContent = 'Copied!';
        setTimeout(() => {
            document.getElementById('copy-kick-link-btn').textContent = originalText;
        }, 2000);
    } catch (error) {
        console.error('Failed to copy:', error);
        alert('Failed to copy link');
    }
});

// Edit Swimlane Modal
let editSwimlaneId = null;

function openEditSwimlaneModal(swimlaneId, swimlaneName) {
    editSwimlaneId = swimlaneId;
    document.getElementById('edit-swimlane-id').value = swimlaneId;
    document.getElementById('edit-swimlane-name').value = swimlaneName;
    openModal('edit-swimlane-modal');
}

document.getElementById('edit-swimlane-form').addEventListener('submit', async (e) => {
    e.preventDefault();

    const swimlaneId = document.getElementById('edit-swimlane-id').value;
    const newName = document.getElementById('edit-swimlane-name').value.trim();

    if (!newName) return;

    // Update local state immediately (optimistic UI)
    const swimlane = currentPoolData.swimlanes.find(s => s.id === swimlaneId);
    if (swimlane) {
        swimlane.name = newName;

        // Update the title in the UI immediately
        const titleEl = document.querySelector(`.swimlane[data-swimlane-id="${swimlaneId}"] .swimlane-title`);
        if (titleEl) {
            titleEl.textContent = newName;
        }
    }

    closeModal('edit-swimlane-modal');

    // Sync to BDO in background
    queueBdoSync('save_pool', { poolData: currentPoolData });
});

document.getElementById('delete-swimlane-btn').addEventListener('click', async () => {
    if (!confirm('Delete this swimlane and all its kicks?')) return;

    const swimlaneId = document.getElementById('edit-swimlane-id').value;

    // Remove from local state
    const index = currentPoolData.swimlanes.findIndex(s => s.id === swimlaneId);
    if (index > -1) {
        currentPoolData.swimlanes.splice(index, 1);

        // Update positions
        currentPoolData.swimlanes.forEach((s, i) => {
            s.position = i;
        });
    }

    closeModal('edit-swimlane-modal');

    // Re-render and sync
    renderSwimlanes();
    queueBdoSync('save_pool', { poolData: currentPoolData });
});
