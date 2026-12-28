// OneDrive AppFolder integration via MSAL.js (PKCE Redirect) & Microsoft Graph API
const OneDriveSync = (() => {
  const SCOPES = ['Files.ReadWrite.AppFolder', 'User.Read'];
  const GRAPH_BASE = 'https://graph.microsoft.com/v1.0/me/drive/special/approot:';
  let msalInstance = null;
  let activeAccount = null;

  function getClientId() {
    return (localStorage.getItem('dz27_client_id') || '').trim();
  }

  function setClientId(id) {
    localStorage.setItem('dz27_client_id', (id || '').trim());
    msalInstance = null;
    activeAccount = null;
  }

  function getRedirectUri() {
    return window.location.origin + window.location.pathname;
  }

  async function init() {
    const clientId = getClientId();
    if (!clientId || typeof msal === 'undefined') return false;

    msalInstance = new msal.PublicClientApplication({
      auth: {
        clientId,
        authority: 'https://login.microsoftonline.com/common',
        redirectUri: getRedirectUri()
      },
      cache: {
        cacheLocation: 'localStorage',
        storeAuthStateInCookie: false
      }
    });

    try {
      const resp = await msalInstance.handleRedirectPromise();
      if (resp && resp.account) {
        activeAccount = resp.account;
      } else {
        const accounts = msalInstance.getAllAccounts();
        if (accounts.length > 0) activeAccount = accounts[0];
      }
    } catch (e) {
      console.warn('MSAL redirect error:', e);
    }
    return Boolean(activeAccount);
  }

  function isConfigured() {
    return Boolean(getClientId());
  }

  function isSignedIn() {
    return Boolean(activeAccount);
  }

  function getAccountEmail() {
    return activeAccount ? (activeAccount.username || activeAccount.name || 'Połączono') : '';
  }

  async function login() {
    if (!msalInstance) await init();
    if (!msalInstance) throw new Error('Brak Client ID lub biblioteki MSAL (sprawdź internet).');
    await msalInstance.loginRedirect({ scopes: SCOPES });
  }

  async function logout() {
    if (!msalInstance || !activeAccount) return;
    await msalInstance.logoutRedirect({ account: activeAccount });
  }

  async function getAccessToken() {
    if (!msalInstance || !activeAccount) return null;
    try {
      const res = await msalInstance.acquireTokenSilent({
        scopes: SCOPES,
        account: activeAccount
      });
      return res.accessToken;
    } catch {
      return null; // 24h SPA refresh token expired -> prompt 1-tap reconnect
    }
  }

  async function downloadFile(path) {
    const token = await getAccessToken();
    if (!token) throw new Error('AUTH_REQUIRED');
    const url = `${GRAPH_BASE}${path}:/content`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`OneDrive download HTTP ${res.status}`);
    return await res.arrayBuffer();
  }

  async function uploadFile(path, arrayBuffer) {
    const token = await getAccessToken();
    if (!token) throw new Error('AUTH_REQUIRED');
    const url = `${GRAPH_BASE}${path}:/content`;
    const res = await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream'
      },
      body: arrayBuffer
    });
    if (!res.ok) throw new Error(`OneDrive upload HTTP ${res.status}`);
    return true;
  }

  async function deleteFile(path) {
    const token = await getAccessToken();
    if (!token) throw new Error('AUTH_REQUIRED');
    const url = `${GRAPH_BASE}${path}`;
    const res = await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` }
    });
    if (res.status === 404) return true;
    return res.ok;
  }

  return {
    init, isConfigured, isSignedIn, getAccountEmail,
    getClientId, setClientId, login, logout,
    downloadFile, uploadFile, deleteFile
  };
})();
