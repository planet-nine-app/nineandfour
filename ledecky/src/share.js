// Share Pool functionality
const { invoke } = window.__TAURI__.core;
const { writeText } = window.__TAURI__.clipboard;

const sharePoolBtn = document.getElementById('share-pool-btn');
const shareLinkInput = document.getElementById('pool-share-link');
const copyLinkBtn = document.getElementById('copy-link-btn');
const grantAccessBtn = document.getElementById('grant-access-btn');
const recipientUuidInput = document.getElementById('recipient-uuid');

// Show/hide share button based on pool selection
poolSelect.addEventListener('change', () => {
    if (poolSelect.value) {
        sharePoolBtn.style.display = 'inline-block';
    } else {
        sharePoolBtn.style.display = 'none';
    }
});

// Open share modal
sharePoolBtn.addEventListener('click', () => {
    if (!currentPool) return;

    // Generate the deep link URL
    const shareLink = `ledecky://pool/${currentPool.bdoUuid}`;
    shareLinkInput.value = shareLink;

    openModal('share-pool-modal');
});

// Copy link to clipboard
copyLinkBtn.addEventListener('click', async () => {
    try {
        await writeText(shareLinkInput.value);
        const originalText = copyLinkBtn.textContent;
        copyLinkBtn.textContent = 'Copied!';
        setTimeout(() => {
            copyLinkBtn.textContent = originalText;
        }, 2000);
    } catch (error) {
        console.error('Failed to copy:', error);
        alert('Failed to copy link');
    }
});

// Grant access to user
grantAccessBtn.addEventListener('click', async () => {
    const recipientUuid = recipientUuidInput.value.trim();
    if (!recipientUuid) {
        alert('Please enter a user UUID or pubKey');
        return;
    }

    if (!currentPool) return;

    try {
        grantAccessBtn.disabled = true;
        grantAccessBtn.textContent = 'Granting...';

        await invoke('grant_pool_access', {
            bdoUuid: currentPool.bdoUuid,
            recipientUuid: recipientUuid
        });

        alert(`Access granted successfully! User can now access this pool via:\n${shareLinkInput.value}`);
        recipientUuidInput.value = '';
    } catch (error) {
        console.error('Failed to grant access:', error);
        alert('Failed to grant access: ' + error);
    } finally {
        grantAccessBtn.disabled = false;
        grantAccessBtn.textContent = 'Grant';
    }
});
