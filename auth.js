// ---------------------------------------------
// auth.js — Updated for MSAL.js v3
// ---------------------------------------------

// Force HTTPS to prevent localStorage partitioning mismatch on custom domains
if (window.location.protocol === "http:" && window.location.hostname !== "localhost") {
    window.location.replace(window.location.href.replace("http:", "https:"));
}

if (window !== window.parent) {
    console.warn("[Startup] Iframe execution detected. Halting script to prevent MSAL race conditions.");
    throw new Error("Iframe execution halted intentionally."); 
}

const msalConfig = {
    auth: {
        clientId: "26f834bc-3365-486c-95ff-1a45a24488b5",
        authority: "https://login.microsoftonline.com/b4b6e20e-14bd-4419-bf0a-c7d2c948c513",
        redirectUri: window.location.origin + "/",
        navigateToLoginRequestUrl: true 
    },
    cache: {
        cacheLocation: "localStorage",
        storeAuthStateInCookie: true
    },
    system: {
        loggerOptions: {
            loggerCallback: (level, message, containsPii) => {
                if (containsPii) return;
                console.log(`[MSAL] ${message}`);
            },
            logLevel: msal.LogLevel.Warning,
            piiLoggingEnabled: false
        }
    }
};

// Scopes
// Token for bw-backend endpoints that need a signed-in user (App Service Authentication): /odoo/inventory, /odoo/purchases, /odoo/customers.
const bwApiScope = `api://${msalConfig.auth.clientId}/Contacts.Update`;
const graphScopes = [
    "User.Read", "Files.ReadWrite.All", "Sites.ReadWrite.All", 
    "Mail.Send.Shared", "Mail.Read", "User.ReadBasic.All"
];

let msalInstance = null;
let userAccount = null;
let authReady = false;

function setActiveAccount(account) {
    userAccount = account || null;
    if (msalInstance && userAccount) {
        msalInstance.setActiveAccount(userAccount);
    }
}

// ------------------------------
// Initialization & Event System (MSAL v3)
// ------------------------------

async function initializeAuth() {
    if (authReady && msalInstance) return;

    // 1. Instantiate the application
    msalInstance = new msal.PublicClientApplication(msalConfig);

    // 2. Await Initialization (REQUIRED breaking change in MSAL v3)
    await msalInstance.initialize();

    // 3. Leverage MSAL's Native Event System for UI State
    msalInstance.addEventCallback((message) => {
        
        // A. Initial Login Success 
        if (message.eventType === msal.EventType.LOGIN_SUCCESS) {
            if (message.payload && message.payload.account) {
                console.log("[Auth] Login Success Event Fired.");
                setActiveAccount(message.payload.account);
                
                if (window.UIrenderer) UIrenderer.updateUIForLoggedInUser();
                
                if (window.loadFreshAppData) window.loadFreshAppData();
            }
        }
        
        // B. Silent Token Refresh
        if (message.eventType === msal.EventType.ACQUIRE_TOKEN_SUCCESS) {
            if (message.payload && message.payload.account) {
                setActiveAccount(message.payload.account);
            }
        }
        
        // C. Logout Success
        if (message.eventType === msal.EventType.LOGOUT_SUCCESS) {
            console.log("[Auth] Logout Success Event Fired.");
            setActiveAccount(null);
            if (window.UIrenderer) UIrenderer.updateUIForLoggedOutUser();
        }
    });

    try {
        await msalInstance.handleRedirectPromise();
    } catch (error) {
        console.error("[Auth] Redirect handling error:", error);
    }

    // 4. Restore active account from cache on load
    const accounts = msalInstance.getAllAccounts();
    if (accounts.length > 0) {
        console.log("[Auth] Existing account restored from cache.");
        setActiveAccount(accounts[0]);
        if (window.UIrenderer) UIrenderer.updateUIForLoggedInUser();
    }

    authReady = true;
}

// ------------------------------
// Sign-in / Sign-out (Hybrid Flow)
// ------------------------------

// Helper function to detect mobile/tablet environments
const isMobileDevice = () => {
    return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
};

async function signIn() {
    if (!msalInstance || !authReady) await initializeAuth();
    
    const loginRequest = { 
        scopes: graphScopes,
        prompt: "select_account" // Clears broken sessions
    };

    try {
        if (isMobileDevice()) {
            console.log("[SignIn] Mobile/Tablet detected. Initiating Redirect Login...");
            // Redirect navigates away, so we don't await a response here.
            // The UI update will be handled by handleRedirectPromise() on reload.
            await msalInstance.loginRedirect(loginRequest);
        } else {
            console.log("[SignIn] Desktop detected. Initiating Popup Login...");
            const response = await msalInstance.loginPopup(loginRequest);
            
            if (response && response.account) {
                console.log("[SignIn] Popup successful. Updating UI.");
                setActiveAccount(response.account);
                if (window.UIrenderer) UIrenderer.updateUIForLoggedInUser();
                if (window.loadFreshAppData) window.loadFreshAppData();
            }
        }
    } catch (error) {
        console.error("[Auth] Login failed or was cancelled:", error);
    }
}

function signOut() {
    if (!msalInstance) return;
    const accountToLogout = msalInstance.getActiveAccount() || msalInstance.getAllAccounts()[0];
    
    if (accountToLogout) {
        if (isMobileDevice()) {
            msalInstance.logoutRedirect({ account: accountToLogout });
        } else {
            msalInstance.logoutPopup({ account: accountToLogout });
        }
    } else {
        if (window.UIrenderer) UIrenderer.updateUIForLoggedOutUser();
    }
}

// ------------------------------
// Centralized Fetch Interceptor
// ------------------------------

async function authenticatedFetch(url, options = {}, scopes = graphScopes) {
    let token = await getAccessToken(scopes);
    
    if (!token) {
        throw new Error("Authentication required to make this request.");
    }

    const headers = new Headers(options.headers || {});
    headers.set("Authorization", `Bearer ${token}`);
    
    let fetchOptions = { ...options, headers };
    let response = await fetch(url, fetchOptions);

    if (response.status === 401) {
        console.warn(`[Fetch Interceptor] 401 Unauthorized on ${url}. Forcing token refresh...`);
        token = await getAccessToken(scopes, true); 
        
        if (token) {
            headers.set("Authorization", `Bearer ${token}`);
            fetchOptions = { ...options, headers };
            response = await fetch(url, fetchOptions);
        }
    }

    return response;
}

// ------------------------------
// Token Acquisition
// ------------------------------

async function getScopedAccessToken(scopes, forceRefresh = false) {
    if (!msalInstance || !authReady) await initializeAuth();

    const account = msalInstance.getActiveAccount() || msalInstance.getAllAccounts()[0];
    if (!account) return null;

    try {
        const response = await msalInstance.acquireTokenSilent({
            scopes,
            account,
            forceRefresh
        });
        return response.accessToken;
    } catch (error) {
        console.warn("[Token] Silent acquisition failed.", error);
        
        // Gracefully handle expired sessions 
        if (error instanceof msal.InteractionRequiredAuthError) {
            console.warn("[Token] Session expired or interaction required. Prompting UI for re-authentication.");
            setActiveAccount(null);
            if (window.UIrenderer) UIrenderer.updateUIForLoggedOutUser();
            return null; 
        }
        
        throw error;
    }
}

async function getAccessToken() { return getScopedAccessToken(graphScopes); }

// Unlike getScopedAccessToken, a refusal here never signs the user out: without this token only the
// Odoo data (inventory, purchases, customers) does not refresh (for example until the scope has been
// consented in Entra).
async function getBwApiToken() {
    if (!msalInstance || !authReady) await initializeAuth();
    const account = msalInstance.getActiveAccount() || msalInstance.getAllAccounts()[0];
    if (!account) return null;
    try {
        const response = await msalInstance.acquireTokenSilent({ scopes: [bwApiScope], account });
        return response.accessToken;
    } catch (error) {
        console.warn("[Token] No token for the BW backend API; Odoo data will not refresh.", error);
        return null;
    }
}

window.authenticatedFetch = authenticatedFetch;