/**
 * Voysta Popup Embed - Standalone JavaScript
 * 
 * Usage:
 * <script
 *   src="voysta-popup-embed.js"
 *   data-agent-token="agt_your_token_here"
 *   data-sounds="always"
 *   data-call-music-url="./call-music.mp3"
 *   data-call-music-volume="0.22"
 * ></script>
 *
 * Sounds: data-sounds="always" (default) plays looping call-music while the room is connected;
 * use "off" to disable. Default music URL is the same directory as this script: call-music.mp3.
 * 
 * Note: The backend URL is configured in the script file itself.
 * This is a self-contained embed that connects to your backend API
 * and provides a popup voice assistant interface.
 */

(function () {
  'use strict';

  // ============================================================================
  // Configuration & Setup
  // ============================================================================

  // Backend URL is hardcoded in the script
  const BACKEND_URL = 'https://voicelabs.cognidax.ai/api/v1/calls/start';

  // Alt Arrow Constant Removed - Generating dynamically in applyButtonStyling for correct sizing
  // Find the script tag - try multiple selectors
  const scriptTag = document.querySelector('script[data-agent-token]') ||
    document.querySelector('script[src*="voysta-popup-embed"]');

  if (!scriptTag) {
    console.error('Voysta embed: Script tag not found. Make sure you have data-agent-token attribute');
    return;
  }

  const agentToken = scriptTag.dataset.agentToken;

  if (!agentToken) {
    console.error('Voysta embed: Missing required attribute. Need data-agent-token');
    console.error('Current values:', { agentToken });
    return;
  }

  // Get script base path for default images
  // Default images (same folder as this JS): avatar.jpg, bg.png, ring.png
  const scriptSrc = scriptTag.src || '';
  const scriptBasePath = scriptSrc ? scriptSrc.substring(0, scriptSrc.lastIndexOf('/')) : '';
  const DEFAULT_AVATAR_PATH = scriptBasePath ? `${scriptBasePath}/avatar.jpg` : 'avatar.jpg';
  const DEFAULT_RING_PATH = scriptBasePath ? `${scriptBasePath}/ring.png` : 'ring.png';
  const DEFAULT_BG_PATH = scriptBasePath ? `${scriptBasePath}/bg.png` : 'bg.png';
  
  function normalizeUrl(url) {
    return (url || '').trim().replace(/\/+$/, '');
  }

  // Optional ring sound (e.g. ring.mp3) - play immediately when popup opens until agent connects
  const RING_SOUND_URL = scriptTag.dataset.ringSoundUrl || (scriptBasePath ? `${scriptBasePath}/ring.mp3` : '');

  // Background music during an active call (after room connects). data-sounds: "always" (default) | "off"
  const SOUNDS_MODE = (scriptTag.dataset.sounds || 'always').toLowerCase();
  const CALL_MUSIC_URL = scriptTag.dataset.callMusicUrl || (scriptBasePath ? `${scriptBasePath}/call-music.mp3` : '');
  const callMusicVolRaw = parseFloat(scriptTag.dataset.callMusicVolume || '0.22');
  const CALL_MUSIC_VOLUME = Math.min(1, Math.max(0, Number.isFinite(callMusicVolRaw) ? callMusicVolRaw : 0.22));

  // Use the optional override or hardcoded backend URL
  let backendUrl = normalizeUrl(scriptTag.dataset.backendUrl || BACKEND_URL);

  function getApiBaseUrl(url) {
    return normalizeUrl(url).replace(/\/api\/v1\/calls\/start\/?$/, '');
  }

  const config = {
    backendUrl: backendUrl,
    backendApiEndpoint: backendUrl.includes('/api/v1/calls/start')
      ? backendUrl
      : backendUrl + '/api/v1/calls/start',
    agentToken: agentToken,
    supportsChat: scriptTag.dataset.supportsChat !== 'false',
    supportsVideo: scriptTag.dataset.supportsVideo !== 'false',
    supportsScreenShare: scriptTag.dataset.supportsScreenShare === 'true',
    preConnectBuffer: scriptTag.dataset.preConnectBuffer !== 'false',
    widgetStyling: null, // Will be loaded from API
    agentName: null, // Will be loaded from API
    callEnabled: true, // Updated from widget-styling API
  };

  console.log('Voysta embed: Initializing with config:', {
    backendUrl: config.backendUrl,
    apiEndpoint: config.backendApiEndpoint,
    hasToken: !!config.agentToken
  });

  // ============================================================================
  // Widget Styling - Fetch from API
  // ============================================================================

  async function fetchWidgetStyling() {
    try {
      // Get base URL from backend URL
      const baseUrl = getApiBaseUrl(config.backendUrl);
      const stylingUrl = `${baseUrl}/api/v1/agent-configs/widget-styling`;

      // Get origin from current page - browser automatically sends Origin header for same-origin requests
      // For cross-origin requests, CORS must be properly configured on the backend
      const origin = window.location.origin;

      console.log('Voysta embed: Fetching widget styling from:', stylingUrl);
      console.log('Voysta embed: Current origin:', origin);
      console.log('Voysta embed: Agent token:', config.agentToken ? `${config.agentToken.substring(0, 10)}...` : 'missing');

      const response = await fetch(stylingUrl, {
        method: 'GET',
        mode: 'cors', // Explicitly enable CORS
        credentials: 'omit', // Don't send cookies
        headers: {
          'Authorization': `Bearer ${config.agentToken}`,
          'Content-Type': 'application/json',
          // Note: Origin header is automatically sent by browser for CORS requests
          // and cannot be set manually (it's a forbidden header)
        },
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('Voysta embed: Failed to fetch widget styling:', {
          status: response.status,
          statusText: response.statusText,
          error: errorText,
          url: stylingUrl,
          origin: origin
        });
        config.callEnabled = false;
        return null;
      }

      const data = await response.json();
      console.log('Voysta embed: Widget styling loaded:', data.widget_styling);
      // Store agent name in config for use in panel
      if (data.agent_name) {
        config.agentName = data.agent_name;
      }
      config.callEnabled = data.call_enabled === true;
      return data.widget_styling || null;
    } catch (error) {
      console.error('Voysta embed: Error fetching widget styling:', error);
      config.callEnabled = false;
      return null;
    }
  }

  // ============================================================================
  // LiveKit SDK Loading
  // ============================================================================

  let LiveKit;
  let Room;
  let RoomEvent;
  let TrackSource;

  function tryAssignLiveKitNamespace(namespace, sourceLabel) {
    if (!namespace) return false;

    // Some UMD builds expose exports under .default
    const candidates = [namespace];
    if (namespace.default) candidates.push(namespace.default);

    for (const candidate of candidates) {
      if (candidate && typeof candidate === 'object' && candidate.Room && candidate.RoomEvent) {
        LiveKit = candidate;
        Room = candidate.Room;
        RoomEvent = candidate.RoomEvent;
        TrackSource = candidate.TrackSource || {};
        console.log(`Voysta embed: LiveKit SDK loaded successfully from ${sourceLabel}`);
        return true;
      }
    }

    return false;
  }

  function detectLiveKitFromWindow() {
    const knownGlobals = [
      ['window.livekitClient', window.livekitClient],
      ['window.LiveKitClient', window.LiveKitClient],
      ['window.LivekitClient', window.LivekitClient],
      ['window.LiveKit', window.LiveKit],
      ['window.livekit', window.livekit],
    ];

    for (const [label, obj] of knownGlobals) {
      if (tryAssignLiveKitNamespace(obj, label)) return true;
    }

    // Fallback: scan all window keys for a namespace containing Room/RoomEvent
    for (const key of Object.keys(window)) {
      try {
        if (tryAssignLiveKitNamespace(window[key], `window.${key}`)) return true;
      } catch (e) {
        // Ignore cross-origin getters
      }
    }

    // Last resort: direct classes on window
    if (window.Room && window.RoomEvent) {
      console.log('Voysta embed: Found Room and RoomEvent directly on window');
      Room = window.Room;
      RoomEvent = window.RoomEvent;
      TrackSource = window.TrackSource || {};
      return true;
    }

    return false;
  }

  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      const existing = Array.from(document.querySelectorAll('script')).find(s => s.src === src);
      if (existing) {
        resolve();
        return;
      }
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.crossOrigin = 'anonymous';
      script.onload = () => resolve();
      script.onerror = (error) => reject(error);
      document.head.appendChild(script);
    });
  }

  function loadLiveKitSDK() {
    return new Promise((resolve, reject) => {
      if (detectLiveKitFromWindow()) {
        resolve();
        return;
      }

      const sdkSources = [
        'https://cdn.jsdelivr.net/npm/livekit-client@2.15.6/dist/livekit-client.umd.js',
        'https://unpkg.com/livekit-client@2.15.6/dist/livekit-client.umd.js',
        `${scriptBasePath}/livekit-client.umd.js`,
      ];

      (async () => {
        let lastError = null;
        for (const source of sdkSources) {
          try {
            console.log('Voysta embed: Loading LiveKit SDK from:', source);
            await loadScriptOnce(source);
            if (detectLiveKitFromWindow()) {
              resolve();
              return;
            }
            lastError = new Error(`Loaded ${source} but no LiveKit global found`);
          } catch (error) {
            console.warn('Voysta embed: Failed to load LiveKit SDK from source:', source, error);
            lastError = error;
          }
        }

        const allKeys = Object.keys(window).filter(k => k.toLowerCase().includes('livekit'));
        console.error('Voysta embed: LiveKit SDK loaded but global not found.', {
          'window.livekit': !!window.livekit,
          'window.livekitClient': !!window.livekitClient,
          'window.LiveKitClient': !!window.LiveKitClient,
          'window.LivekitClient': !!window.LivekitClient,
          'window.LiveKit': !!window.LiveKit,
          'allKeys': allKeys,
        });
        reject(lastError || new Error('Failed to load LiveKit SDK'));
      })();
    });
  }

  // ============================================================================
  // State Management
  // ============================================================================

  // Application State
  let callTimerInterval = null;
  const state = {
    callDuration: '00:00',
    callStartTime: null,
    popupOpen: false,
    isConnecting: false,
    isConnected: false,
    error: null,
    room: null,
    connectionDetails: null,
    roomIdentifier: null, // Store room identifier for end call API
    agentState: 'disconnected', // disconnected, connecting, listening, thinking, speaking
    chatOpen: false,
    messages: [],
    isAnimating: false,
  };

  // Track the loading animation cleanup function
  let stopLoadingAnimation = null;

  const listeners = {
    popupOpen: [],
    error: [],
    connection: [],
    agentState: [],
    messages: [],
    callDuration: [],
  };

  function setState(updates) {
    Object.assign(state, updates);
    // Notify listeners for updated keys
    Object.keys(updates).forEach(key => {
      if (listeners[key]) {
        listeners[key].forEach(fn => fn(updates[key], state));
      }
    });
    // Ensure UI refreshes when connection state changes (no dedicated listener key)
    if ('isConnected' in updates || 'isConnecting' in updates || 'connectionDetails' in updates) {
      (listeners.connection || []).forEach(fn => fn(state.connectionDetails, state));
    }
  }

  function startTimer() {
    if (callTimerInterval) clearInterval(callTimerInterval);
    state.callStartTime = Date.now();
    callTimerInterval = setInterval(() => {
      const diff = Math.floor((Date.now() - state.callStartTime) / 1000);
      const mins = Math.floor(diff / 60).toString().padStart(2, '0');
      const secs = (diff % 60).toString().padStart(2, '0');
      setState({ callDuration: `${mins}:${secs}` });
    }, 1000);
  }

  function stopTimer() {
    if (callTimerInterval) {
      clearInterval(callTimerInterval);
      callTimerInterval = null;
    }
    state.callStartTime = null;
    setState({ callDuration: '00:00' });
  }

  function on(event, callback) {
    if (listeners[event]) {
      listeners[event].push(callback);
    }
  }

  // Ring sound - plays when popup opens, stops when agent connects or call ends
  let ringAudio = null;
  let ringPlayPromise = null;
  let ringShouldBePlaying = false;

  function ensureRingAudio() {
    if (!ringAudio && RING_SOUND_URL) {
      ringAudio = new Audio(RING_SOUND_URL);
      ringAudio.loop = true;
    }
  }

  function startRinging() {
    ensureRingAudio();
    if (!ringAudio) return;
    try {
      ringShouldBePlaying = true;
      ringAudio.currentTime = 0;
      ringPlayPromise = ringAudio.play();
      if (ringPlayPromise && typeof ringPlayPromise.catch === 'function') {
        ringPlayPromise.catch((err) => {
          // Common when play() is interrupted by a fast pause() on state changes.
          if (!ringShouldBePlaying && err && err.name === 'AbortError') return;
          console.warn('Voysta embed: Ring playback blocked by browser', err);
        }).finally(() => {
          ringPlayPromise = null;
        });
      } else {
        ringPlayPromise = null;
      }
    } catch (e) {
      console.warn('Voysta embed: Error starting ring audio', e);
    }
  }

  function stopRinging() {
    if (!ringAudio) return;
    try {
      ringShouldBePlaying = false;
      ringAudio.pause();
      ringAudio.currentTime = 0;
    } catch (e) {
      console.warn('Voysta embed: Error stopping ring audio', e);
    }
  }

  // Looping background music for the active call (low volume; separate from ring tone)
  let callBackgroundAudio = null;

  function callSoundsEnabled() {
    return SOUNDS_MODE !== 'off' && SOUNDS_MODE !== 'false' && SOUNDS_MODE !== '0';
  }

  function ensureCallBackgroundAudio() {
    if (!callSoundsEnabled() || !CALL_MUSIC_URL) return;
    if (!callBackgroundAudio) {
      callBackgroundAudio = new Audio(CALL_MUSIC_URL);
      callBackgroundAudio.loop = true;
      callBackgroundAudio.volume = CALL_MUSIC_VOLUME;
    }
  }

  function startCallBackgroundMusic() {
    if (!callSoundsEnabled() || !CALL_MUSIC_URL) return;
    ensureCallBackgroundAudio();
    if (!callBackgroundAudio) return;
    try {
      callBackgroundAudio.volume = CALL_MUSIC_VOLUME;
      callBackgroundAudio.play().catch((err) => {
        console.warn('Voysta embed: Call background music playback blocked or failed:', err);
      });
    } catch (e) {
      console.warn('Voysta embed: Error starting call background music', e);
    }
  }

  function stopCallBackgroundMusic() {
    if (!callBackgroundAudio) return;
    try {
      callBackgroundAudio.pause();
      callBackgroundAudio.currentTime = 0;
    } catch (e) {
      console.warn('Voysta embed: Error stopping call background music', e);
    }
  }

  // ============================================================================
  // Backend API Integration
  // ============================================================================

  async function fetchConnectionDetails() {
    try {
      console.log('Voysta embed: Fetching connection details from:', config.backendApiEndpoint);

      const response = await fetch(config.backendApiEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${config.agentToken}`,
        },
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('Voysta embed: API error response:', response.status, errorText);
        throw new Error(`Backend API error (${response.status}): ${errorText}`);
      }

      const data = await response.json();
      console.log('Voysta embed: Full backend response:', data);
      console.log('Voysta embed: Received connection details:', {
        hasRoom: !!data.room,
        hasToken: !!data.user_token,
        websocketUrl: data.websocket_url || data.room?.url,
        roomName: data.room?.name
      });

      // Backend returns: { room: { name, sid, url }, user_token, user_identity, websocket_url }
      const serverUrl = data.websocket_url || data.room?.url;
      if (!serverUrl) {
        throw new Error('No websocket URL found in backend response');
      }
      if (!data.user_token) {
        throw new Error('No user token found in backend response');
      }

      // Store room identifier for end call
      const roomIdentifier = data.room?.name || data.room?.sid || '';
      console.log('Voysta embed: Storing room identifier:', roomIdentifier);

      return {
        serverUrl: serverUrl,
        roomName: data.room?.name || '',
        participantName: data.user_identity || 'user',
        participantToken: data.user_token || '',
        roomIdentifier: roomIdentifier,
      };
    } catch (error) {
      console.error('Voysta embed: Error fetching connection details:', error);
      throw error;
    }
  }

  async function endCall(roomIdentifier) {
    const roomId = roomIdentifier != null ? roomIdentifier : state.roomIdentifier;
    if (!roomId) {
      console.warn('Voysta embed: No room identifier available for end call');
      return;
    }

    try {
      // Construct the end call URL with the room identifier
      const baseUrl = config.backendUrl.replace(/\/api\/v1\/calls\/start.*$/, '');
      const endCallUrl = `${baseUrl}/api/v1/calls/room/${encodeURIComponent(roomId)}/end`;

      console.log('Voysta embed: Ending call at:', endCallUrl);

      const response = await fetch(endCallUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${config.agentToken}`,
        },
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('Voysta embed: End call API error:', response.status, errorText);
        // Don't throw error - still disconnect locally even if API fails
      } else {
        console.log('Voysta embed: Call ended successfully');
      }
    } catch (error) {
      console.error('Voysta embed: Error ending call:', error);
      // Don't throw error - still disconnect locally even if API fails
    }
  }

  // ============================================================================
  // LiveKit Connection
  // ============================================================================

  async function connectToRoom() {
    if (!state.room || state.room.state !== 'disconnected') {
      console.log('Voysta embed: Room not ready for connection. State:', state.room?.state);
      return;
    }

    if (!state.connectionDetails) {
      throw new Error('No connection details available');
    }

    setState({ isConnecting: true, error: null });

    try {
      // Connect to room first, then enable microphone after connection
      // Backend creates the room, so we need to connect first
      console.log('Voysta embed: Connecting to room...', {
        serverUrl: state.connectionDetails.serverUrl,
        roomName: state.connectionDetails.roomName
      });

      // Step 1: Connect to room first (backend already created the room)
      // Wait for connection to complete
      const connectPromise = state.room.connect(
        state.connectionDetails.serverUrl,
        state.connectionDetails.participantToken
      );

      // Also wait for Connected event to ensure connection is fully established
      const connectedPromise = new Promise((resolve) => {
        const handler = () => {
          state.room.off(RoomEvent.Connected, handler);
          resolve();
        };
        state.room.on(RoomEvent.Connected, handler);
      });

      // Wait for both the connect promise and the connected event
      await Promise.all([connectPromise, connectedPromise]);

      console.log('Voysta embed: Room connected (state:', state.room.state, '), enabling microphone...');

      // Step 2: Enable microphone AFTER connection is fully established
      // This prevents timeout errors since the engine is now connected
      await state.room.localParticipant.setMicrophoneEnabled(true);

      console.log('Voysta embed: Successfully connected to room and microphone enabled');
      setState({ isConnecting: false, isConnected: true });

      // Monitor agent state
      monitorAgentState();
    } catch (error) {
      console.error('Voysta embed: Error connecting to room:', error);
      setState({
        isConnecting: false,
        error: {
          title: 'Connection Error',
          description: error.message || 'Failed to connect to the agent',
        },
      });
      throw error;
    }
  }

  function monitorAgentState() {
    if (!state.room) return;

    // Track local user speaking state for better detection of silence (Thinking state)
    let userSpeaking = false;

    const checkAgent = () => {
      try {
        // Check if remoteParticipants exists and is a Map
        if (!state.room || !state.room.remoteParticipants) {
          // console.log('Voysta embed: No remoteParticipants available yet');
          setState({ agentState: 'connecting' });
          return;
        }

        // remoteParticipants is a Map, convert to array
        const remoteParticipants = state.room.remoteParticipants;
        const participantsArray = Array.from(remoteParticipants.values());
        const agent = participantsArray.find(p => p && p.isAgent);

        if (agent) {
          // Check if agent is speaking using ActiveSpeaker detection
          const isActiveSpeaker = state.room.activeSpeakers &&
            state.room.activeSpeakers.some(p => p.identity === agent.identity);

          // Fallback to track mute status
          let isUnmuted = false;
          if (agent.audioTracks && agent.audioTracks.size > 0) {
            const audioTrack = Array.from(agent.audioTracks.values())[0]?.track;
            if (audioTrack && !audioTrack.isMuted) {
              isUnmuted = true;
            }
          }

          if (isActiveSpeaker || isUnmuted) {
            if (!state.callStartTime) startTimer();
            setState({ agentState: 'speaking' });
            return;
          }

          // If user is speaking, agent is listening
          if (userSpeaking) {
            setState({ agentState: 'listening' });
            return;
          }

          // If neither is speaking, agent is thinking/preparing (silence gap)
          setState({ agentState: 'thinking' });
        } else {
          // console.log('Voysta embed: No agent found yet');
          setState({ agentState: 'connecting' });
        }
      } catch (error) {
        console.error('Voysta embed: Error checking agent state:', error);
        setState({ agentState: 'connecting' });
      }
    };

    // Initial check
    checkAgent();

    // Listen for participant events
    state.room.on(RoomEvent.ParticipantConnected, (participant) => {
      checkAgent();
    });

    state.room.on(RoomEvent.ParticipantDisconnected, (participant) => {
      if (participant?.isAgent) {
        console.log('Voysta embed: Agent left the room — ending call for user');
        disconnect();
        return;
      }
      checkAgent();
    });

    state.room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
      checkAgent();
    });

    state.room.on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
      checkAgent();
    });

    state.room.on(RoomEvent.TrackMuted, (publication, participant) => {
      checkAgent();
    });

    state.room.on(RoomEvent.TrackUnmuted, (publication, participant) => {
      checkAgent();
    });

    // Add Active Speaker detection for robust VAD of both Agent and User
    state.room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
      if (state.room.localParticipant) {
        userSpeaking = speakers.some(p => p.identity === state.room.localParticipant.identity);
      }
      checkAgent();
    });

    // Timeout check for agent not joining
    setTimeout(() => {
      if (state.agentState === 'connecting') {
        console.warn('Voysta embed: Agent did not join within 10 seconds');
        setState({
          error: {
            title: 'Session ended',
            description: 'Agent did not join the room.',
          },
        });
      }
    }, 10000);
  }

  async function disconnect() {
    stopRinging();
    stopCallBackgroundMusic();
    stopTimer();
    const roomIdForEndCall = state.roomIdentifier;
    // Update UI state immediately so user sees call ended (no refresh needed)
    setState({
      popupOpen: false,
      isConnected: false,
      isConnecting: false,
      agentState: 'disconnected',
      connectionDetails: null,
      roomIdentifier: null,
    });
    // Disconnect room immediately (sync)
    if (state.room && state.room.state !== 'disconnected') {
      state.room.disconnect();
    }
    // Notify backend in background; do not block UI
    if (roomIdForEndCall) {
      endCall(roomIdForEndCall).catch((err) => console.warn('Voysta embed: End call API failed:', err));
    }
  }

  // ============================================================================
  // UI Components - CSS
  // ============================================================================

  const styles = `
    #voysta-embed-wrapper {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      --color-bg1: #ffffff;
      --color-bg2: #f8f9fa;
      --color-fg0: #000000;
      --color-fg1: #1a1a1a;
      --color-fgAccent: #0066ff;
      --color-separator1: #e5e7eb;
      --color-destructive: #ef4444;
      --color-destructive-foreground: #ffffff;
      --color-muted: #9ca3af;
      background: transparent;
    }

    @media (prefers-color-scheme: dark) {
      #voysta-embed-wrapper {
        --color-bg1: #1a1a1a;
        --color-bg2: #2a2a2a;
        --color-fg0: #ffffff;
        --color-fg1: #f3f4f6;
        --color-separator1: #374151;
        --color-separator2: #4b5563;
      }
    }

    #voysta-embed-wrapper * {
      box-sizing: border-box;
    }

    /* Force solid backgrounds - highest specificity for shadow DOM */
    #voysta-popup,
    #voysta-popup-content,
    #voysta-action-bar,
    #voysta-audio-visualizer,
    #voysta-error {
      background-color: #ffffff !important;
      background: #ffffff !important;
      opacity: 1 !important;
    }

    /* Trigger Button */
    #voysta-trigger-btn {
      position: fixed;
      right: 20px;
      bottom: 20px;
      width: 64px;
      height: 64px;
      border-radius: 50%;
      border: none;
      cursor: pointer;
      z-index: 9999;
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.2);
      transition: all 0.3s ease;
      padding: 0;
      background: transparent;
      display: flex;
      align-items: center;
      justify-content: center;
      backdrop-filter: none;
    }
    
    /* Full layout button label */
    #voysta-trigger-btn .voysta-button-label {
      color: inherit;
      font-size: 14px;
      font-weight: 500;
      font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      white-space: nowrap;
      margin: 0;
      padding: 0;
    }

    #voysta-trigger-btn:hover {
      transform: scale(1.1);
      box-shadow: 0 6px 25px rgba(0, 0, 0, 0.3);
    }

    #voysta-trigger-btn:active {
      transform: scale(0.95);
    }
    
    /* Hover effect for icon and label - will be set via JavaScript */
    #voysta-trigger-icon,
    #voysta-trigger-btn .voysta-button-label {
      transition: color 0.2s ease;
    }

    #voysta-trigger-ring {
      position: absolute;
      inset: 0;
      border-radius: 50%;
      background: #0066ff !important;
      background-color: #0066ff !important;
      z-index: 1;
      transition: all 0.3s ease;
      opacity: 1 !important;
    }

    /* Removed connecting/connected color changes - button keeps original color */

    @keyframes pulse-ring {
      0% {
        transform: scale(1);
      }
      50% {
        transform: scale(1.1);
      }
      100% {
        transform: scale(1);
      }
    }

    #voysta-trigger-icon {
      position: relative;
      width: 64px;
      height: 64px;
      border-radius: 50%;
      background: #0066ff !important;
      background-color: #0066ff !important;
      display: grid;
      place-items: center;
      z-index: 2;
      transition: all 0.3s ease;
      color: white;
      font-size: 24px;
      opacity: 1 !important;
    }

    /* Removed connecting/connected color changes - button keeps original color */

    @keyframes pulse-icon {
      0%, 100% {
        transform: scale(1);
      }
      50% {
        transform: scale(1.05);
      }
    }

    #voysta-trigger-icon svg {
      width: 28px;
      height: 28px;
      fill: currentColor;
    }

    #voysta-trigger-icon .icon-phone {
      width: 28px;
      height: 28px;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    /* Popup Container - Hidden (not needed during calls) */
    #voysta-popup {
      position: fixed;
      right: 20px;
      bottom: 100px;
      left: auto;
      width: auto;
      max-width: 480px;
      height: auto;
      margin-left: 0;
      background: transparent;
      border-radius: 8px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.2);
      z-index: 9998;
      display: none;
      flex-direction: column;
      overflow: hidden;
      opacity: 0;
      transform: translateY(8px);
      transition: opacity 0.55s ease, transform 0.55s ease;
      pointer-events: none;
      backdrop-filter: none;
      visibility: hidden;
    }

    #voysta-popup.open {
      display: flex;
      opacity: 1;
      transform: translateY(0);
      pointer-events: auto;
      visibility: visible;
    }

    @media (min-width: 768px) {
      #voysta-popup {
        left: auto;
      }
    }

    /* Popup Content */
    #voysta-popup-content {
      flex: 1;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      position: relative;
      background: transparent;
    }

    /* Audio Visualizer */
    #voysta-audio-visualizer {
      position: relative;
      width: 100%;
      height: 100%;
      border-radius: inherit;
      background: transparent;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 24px 16px 16px;
      box-sizing: border-box;
    }

    #voysta-panel-talk-pill {
      padding: 4px 8px;
      border-radius: 12px;
      background: rgba(0, 0, 0, 0.6);
      color: #ffffff;
      font-size: 10px;
      font-weight: 500;
      font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      margin-bottom: 16px;
      white-space: nowrap;
    }

    #voysta-panel-avatar-ring {
      width: 120px;
      height: 118px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      background-size: cover;
      background-position: center;
      background-repeat: no-repeat;
      position: relative;
      z-index: 1;
    }

    #voysta-panel-avatar {
      width: 80px;
      height: 80px;
      border-radius: 50%;
      background-size: cover;
      background-position: center;
      background-repeat: no-repeat;
      position: relative;
      z-index: 3;
    }

    #voysta-panel-name {
      font-size: 13px;
      font-weight: 600;
      font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      color: #000000;
      margin-top: 8px;
      margin-bottom: 8px;
    }

    /* Action Bar */
    #voysta-action-bar {
      position: absolute;
      bottom: 8px;
      left: 0;
      right: 0;
      background: transparent;
      border-top: none;
      padding: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 10;
    }

    .voysta-btn {
      padding: 10px 20px;
      border-radius: 24px;
      border: none;
      cursor: pointer;
      font-size: 14px;
      font-weight: 600;
      transition: all 0.2s ease;
      display: flex;
      align-items: center;
      gap: 8px;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
    }

    .voysta-btn-primary {
      background: var(--color-fgAccent);
      color: white;
    }

    .voysta-btn-primary:hover {
      opacity: 0.9;
      transform: translateY(-1px);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
    }

    .voysta-btn-primary:active {
      transform: translateY(0);
    }

    .voysta-btn-primary.muted {
      background: var(--color-destructive);
    }

    /* Error Message — solid layer so text is never on top of blurred panel chrome */
    #voysta-error {
      position: absolute;
      inset: 0;
      display: none;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 24px;
      text-align: center;
      background: #ffffff !important;
      background-color: #ffffff !important;
      z-index: 100;
      border-radius: inherit;
      isolation: isolate;
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
      filter: none;
    }

    @media (prefers-color-scheme: dark) {
      #voysta-error {
        background: #1a1a1a !important;
        background-color: #1a1a1a !important;
      }
      #voysta-error h3 {
        color: #f3f4f6;
      }
      #voysta-error p {
        color: #9ca3af;
      }
    }

    #voysta-error.show {
      display: flex;
    }

    #voysta-error h3 {
      margin: 0 0 8px 0;
      color: #1a1a1a;
      font-size: 16px;
      font-weight: 600;
      font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    }

    #voysta-error p {
      margin: 0;
      color: #666666;
      font-size: 14px;
      font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    }

    /* ============================================
       PREMIUM UI ENHANCEMENTS
       ============================================ */

    /* Premium popup styling with elegant shadows and border glow */
    #voysta-popup {
      box-shadow: 
        0 25px 50px -12px rgba(0, 0, 0, 0.35),
        0 12px 24px -8px rgba(0, 0, 0, 0.2),
        0 0 0 1px rgba(255, 255, 255, 0.08),
        inset 0 1px 0 rgba(255, 255, 255, 0.1);
      border: 1px solid rgba(255, 255, 255, 0.12);
      transition: opacity 0.4s cubic-bezier(0.4, 0, 0.2, 1),
                  transform 0.4s cubic-bezier(0.4, 0, 0.2, 1),
                  box-shadow 0.3s ease;
    }

    /* Smooth open animation - Springy playful entrance on CONTAINER */
    #voysta-popup.open {
      /* GSAP-style springy entrance (0.7s) with subtle overshoot */
      animation: voysta-popup-enter 0.7s cubic-bezier(0.34, 1.56, 0.64, 1) forwards;
      transform-origin: bottom right;
      opacity: 1;
    }

    /* Content inherits container animation - no separate animation needed */
    #voysta-popup.open #voysta-popup-content {
      opacity: 1;
    }

    /* Springy entrance - scale up with subtle overshoot */
    @keyframes voysta-popup-enter {
      0% {
        opacity: 0;
        transform: scale(0.85) translateY(var(--voysta-anim-y, 20px));
      }
      100% {
        opacity: 1;
        transform: scale(1) translateY(0);
      }
    }

    /* Reverse spring exit - scale down and move down */
    @keyframes voysta-popup-exit {
      0% {
        opacity: 1;
        transform: scale(1) translateY(0);
      }
      100% {
        opacity: 0;
        transform: scale(0.85) translateY(var(--voysta-anim-y, 20px));
      }
    }

    /* Subtle idle float to make it feel alive */
    @keyframes voysta-popup-float {
      0%, 100% { transform: translateY(0); }
      50% { transform: translateY(-4px); }
    }
    @keyframes voysta-spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }

    /* Closing animation on CONTAINER - elegant gentle exit */
    #voysta-popup.closing {
      animation: voysta-popup-exit 0.5s cubic-bezier(0.4, 0, 0.2, 1) forwards;
      transform-origin: bottom right;
    }

    /* Content follows container animation */
    #voysta-popup.closing #voysta-popup-content {
      opacity: 1;
    }

    // @keyframes voysta-popup-exit {
    //   0% {
    //     opacity: 1;
    //     transform: scale(1);
    //   }
    //   100% {
    //     opacity: 0;
    //     transform: scale(0.96);
    //   }
    // }



    /* Avatar wrapper - contains waves and ring */
    #voysta-avatar-wrapper {
      position: relative;
      width: 120px;
      height: 120px;
      display: flex;
      align-items: center;
      justify-content: center;
      margin-bottom: 12px;
      z-index: 10;
    }

    /* Wave animation container - positioned behind the ring */
    .voysta-wave-container {
      position: absolute;
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      pointer-events: none;
      z-index: 1;
    }

    /* Individual wave ring - starts from ring size (120px) */
    .voysta-wave {
      position: absolute;
      width: 120px;
      height: 120px;
      border-radius: 50%;
      opacity: 0;
      transform: scale(1);
      pointer-events: none;
    }

    /* Cool/Holo gradient waves - matching the ring image */
    .voysta-wave:nth-child(1) {
      background: radial-gradient(circle, 
        rgba(0, 200, 255, 0.5) 0%, 
        rgba(0, 120, 255, 0.3) 40%, 
        transparent 70%);
    }

    .voysta-wave:nth-child(2) {
      background: radial-gradient(circle, 
        rgba(180, 60, 255, 0.4) 0%, 
        rgba(255, 60, 180, 0.25) 45%, 
        transparent 75%);
    }

    .voysta-wave:nth-child(3) {
      background: radial-gradient(circle, 
        rgba(60, 100, 255, 0.35) 0%, 
        rgba(120, 50, 220, 0.2) 50%, 
        transparent 80%);
    }

    /* Speaking state - flowing, organic sound waves */
    .speaking .voysta-wave {
      animation: voysta-wave-pulse 3s ease-out infinite;
    }

    .speaking .voysta-wave:nth-child(1) {
      animation-delay: 0s;
    }

    .speaking .voysta-wave:nth-child(2) {
      animation-delay: 0.5s;
    }

    .speaking .voysta-wave:nth-child(3) {
      animation-delay: 1s;
    }

    @keyframes voysta-wave-pulse {
      0% {
        transform: scale(1);
        opacity: 0.8;
      }
      100% {
        transform: scale(2.2);
        opacity: 0;
      }
    }

    @keyframes voysta-pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.7; transform: scale(0.95); }
    }

    /* Call ending - graceful fade out */
    .call-ending .voysta-wave {
      animation: voysta-wave-fade-out 0.5s ease-out forwards !important;
    }

    @keyframes voysta-wave-fade-out {
      0% {
        opacity: 0.5;
      }
      100% {
        opacity: 0;
        transform: scale(1.5);
      }
    }

    /* Subtle glow effect on avatar ring only when speaking */
    .speaking #voysta-panel-avatar-ring {
      box-shadow: 
        0 0 25px rgba(0, 200, 255, 0.4),
        0 0 50px rgba(180, 60, 255, 0.2);
      transition: box-shadow 0.3s ease;
    }

    /* Avatar ring gets a soft ambient glow when idle */
    #voysta-panel-avatar-ring {
      width: 120px;
      height: 118px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      background-size: cover;
      background-position: center;
      background-repeat: no-repeat;
      position: relative;
      z-index: 2;
      transition: box-shadow 0.5s ease;
    }

    /* Premium styling for the talk pill */
    #voysta-panel-talk-pill {
      background: linear-gradient(135deg, 
        rgba(0, 0, 0, 0.7) 0%, 
        rgba(30, 30, 40, 0.8) 100%);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      box-shadow: 
        0 4px 12px rgba(0, 0, 0, 0.3),
        inset 0 1px 0 rgba(255, 255, 255, 0.1);
      border: 1px solid rgba(255, 255, 255, 0.08);
    }

    /* Premium disconnect button hover glow */
    #voysta-disconnect-btn:hover {
      /* Removed box-shadow */
    }

    /* Subtle breathing animation for avatar when speaking */
    .speaking #voysta-panel-avatar {
      animation: voysta-avatar-breathe 1.5s ease-in-out infinite;
    }

    @keyframes voysta-avatar-breathe {
      0%, 100% {
        box-shadow: 0 0 0 0 rgba(255, 255, 255, 0.1);
      }
      50% {
        box-shadow: 0 0 0 4px rgba(255, 255, 255, 0.15);
      }
    }
  `;

  // ============================================================================
  // UI Components - HTML & DOM
  // ============================================================================

  function createUI(customStyling = null) {
    console.log('Voysta embed: Creating UI elements...');

    // Create wrapper (shadow DOM)
    const wrapper = document.createElement('div');
    wrapper.id = 'voysta-embed-wrapper';
    document.body.appendChild(wrapper);
    console.log('Voysta embed: Wrapper created');

    // Create shadow root
    const shadowRoot = wrapper.attachShadow({ mode: 'open' });

    // Add styles
    const styleEl = document.createElement('style');
    styleEl.textContent = styles;
    shadowRoot.appendChild(styleEl);

    // Trigger button
    const triggerBtn = document.createElement('button');
    triggerBtn.id = 'voysta-trigger-btn';
    triggerBtn.setAttribute('aria-label', 'Start voice call');

    const triggerRing = document.createElement('div');
    triggerRing.id = 'voysta-trigger-ring';
    triggerRing.style.opacity = '1';

    const triggerIcon = document.createElement('div');
    triggerIcon.id = 'voysta-trigger-icon';
    triggerIcon.style.opacity = '1';

    // Apply styling using the utility function (handles defaults)
    const normalizedStyling = applyButtonStyling(triggerBtn, triggerRing, triggerIcon, customStyling);

    triggerBtn.appendChild(triggerRing);
    triggerBtn.appendChild(triggerIcon);
    shadowRoot.appendChild(triggerBtn);

    // Ensure styling is applied immediately (override any CSS defaults)
    // This is important to prevent CSS !important rules from showing default colors
    setTimeout(() => {
      applyButtonStyling(triggerBtn, triggerRing, triggerIcon, customStyling);
    }, 0);

    console.log('Voysta embed: Trigger button created with styling:', customStyling);

    // Popup container
    const popup = document.createElement('div');
    popup.id = 'voysta-popup';
    // Don't set white background - will be set by updateUI based on styling
    popup.style.background = 'transparent';
    popup.style.backgroundColor = 'transparent';

    const popupContent = document.createElement('div');
    popupContent.id = 'voysta-popup-content';
    // Don't set white background - will be set by updateUI based on styling
    popupContent.style.background = 'transparent';
    popupContent.style.backgroundColor = 'transparent';

    const audioVisualizer = document.createElement('div');
    audioVisualizer.id = 'voysta-audio-visualizer';
    audioVisualizer.style.background = 'transparent';
    audioVisualizer.style.backgroundColor = 'transparent';
    // Use agent name from config, fallback to "Agent" if not loaded yet
    const agentName = config.agentName || 'Agent';
    audioVisualizer.innerHTML = `
      <div id="voysta-panel-talk-pill">Talk to interrupt</div>
      <div id="voysta-avatar-wrapper">
        <div class="voysta-wave-container">
          <div class="voysta-wave"></div>
          <div class="voysta-wave"></div>
          <div class="voysta-wave"></div>
        </div>
        <div id="voysta-panel-avatar-ring">
          <div id="voysta-panel-avatar"></div>
        </div>
      </div>
      <div id="voysta-panel-name">${agentName}</div>
    `;

    const errorDiv = document.createElement('div');
    errorDiv.id = 'voysta-error';
    errorDiv.innerHTML = `
      <h3></h3>
      <p></p>
    `;

    const actionBar = document.createElement('div');
    actionBar.id = 'voysta-action-bar';
    actionBar.style.background = 'transparent';
    actionBar.style.backgroundColor = 'transparent';
    actionBar.innerHTML = `
      <div id="voysta-loading-container" style="display: none; align-items: center; justify-content: center;"></div>
      <button class="voysta-btn voysta-btn-primary" id="voysta-disconnect-btn" style="display: none;"></button>
    `;

    popupContent.appendChild(audioVisualizer);
    popupContent.appendChild(errorDiv);
    popupContent.appendChild(actionBar);
    popup.appendChild(popupContent);
    shadowRoot.appendChild(popup);

    return {
      shadowRoot,
      triggerBtn,
      triggerRing,
      triggerIcon,
      popup,
      popupContent,
      audioVisualizer,
      errorDiv,
      actionBar,
      disconnectBtn: shadowRoot.querySelector('#voysta-disconnect-btn'),
    };
  }

  // ============================================================================
  // Widget Styling Utilities
  // ============================================================================

  // Default styling if nothing is in response
  const DEFAULT_STYLING = {
    visual_layout: 'Compact',
    placement: 'bottom-right',
    dimensions: 'Floating Button',
    button_label: 'Call me',
    avatar: {
      type: 'Icon',
      icon_name: 'phoneCalling' // Default Solar Icons name
    },
    colors: {
      background: '#1309A6',
      notif_icon: '#F9FAFF',
      notif_icon_hover: '#1E9F05'
    },
    size: 64,
    radius: 32,
    // Panel sheet defaults
    avatar_ring_enabled: true,
    end_button: {
      background: '#18181B',
      background_hover: '#18181B',
      text_icon: '#E15451',
      text_icon_hover: '#E15451',
      size: 40,
      radius: 20,
      icon_name: 'endCallLineDuotone'
    },
    panel: {
      background_type: 'Default',
      background_color: '#120807',
      background_url: null,
      size: 280,
      radius: 8
    }
  };

  // Normalize styling - merge with defaults
  function normalizeStyling(styling) {
    if (!styling) {
      return DEFAULT_STYLING;
    }

    // Normalize panel background - handle default images
    const panelBackgroundType = styling.panel?.background_type || DEFAULT_STYLING.panel.background_type;
    let panelBackgroundUrl = styling.panel?.background_url || null;

    // If background_type is 'Default' or 'Image' without URL, use default panel background image
    if (panelBackgroundType === 'Default') {
      panelBackgroundUrl = DEFAULT_BG_PATH;
    } else if (panelBackgroundType === 'Image' && !panelBackgroundUrl) {
      // If Image type but no URL provided, use default bg.png
      panelBackgroundUrl = DEFAULT_BG_PATH;
    }

    return {
      visual_layout: styling.visual_layout || DEFAULT_STYLING.visual_layout,
      placement: styling.placement || DEFAULT_STYLING.placement,
      dimensions: styling.dimensions || DEFAULT_STYLING.dimensions,
      button_label: styling.button_label || DEFAULT_STYLING.button_label,
      avatar: {
        type: styling.avatar?.type || DEFAULT_STYLING.avatar.type,
        icon_name: styling.avatar?.icon_name || styling.avatar?.icon_type || DEFAULT_STYLING.avatar.icon_name, // Support both icon_name (new) and icon_type (old)
        icon_type: styling.avatar?.icon_type || null, // Keep for backward compatibility
        url: styling.avatar?.url || null
      },
      colors: {
        background: styling.colors?.background || DEFAULT_STYLING.colors.background,
        notif_icon: styling.colors?.notif_icon || DEFAULT_STYLING.colors.notif_icon,
        notif_icon_hover: styling.colors?.notif_icon_hover || DEFAULT_STYLING.colors.notif_icon_hover
      },
      size: styling.size || DEFAULT_STYLING.size,
      radius: styling.radius !== undefined ? styling.radius : DEFAULT_STYLING.radius,
      // Panel sheet styling
      avatar_ring_enabled: styling.avatar_ring_enabled !== undefined ? styling.avatar_ring_enabled : DEFAULT_STYLING.avatar_ring_enabled,
      end_button: {
        background: styling.end_button?.background || DEFAULT_STYLING.end_button.background,
        background_hover: styling.end_button?.background_hover || DEFAULT_STYLING.end_button.background_hover,
        text_icon: styling.end_button?.text_icon || DEFAULT_STYLING.end_button.text_icon,
        text_icon_hover: styling.end_button?.text_icon_hover || DEFAULT_STYLING.end_button.text_icon_hover,
        size: styling.end_button?.size !== undefined ? styling.end_button.size : DEFAULT_STYLING.end_button.size,
        radius: styling.end_button?.radius !== undefined ? styling.end_button.radius : DEFAULT_STYLING.end_button.radius,
        icon_name: styling.end_button?.icon_name || DEFAULT_STYLING.end_button.icon_name
      },
      panel: {
        background_type: panelBackgroundType,
        background_color: styling.panel?.background_color || DEFAULT_STYLING.panel.background_color,
        background_url: panelBackgroundUrl,
        size: styling.panel?.size !== undefined ? styling.panel.size : DEFAULT_STYLING.panel.size,
        radius: styling.panel?.radius !== undefined ? styling.panel.radius : DEFAULT_STYLING.panel.radius
      }
    };
  }

  // Helper function to get default image paths (for use in rendering)
  function getDefaultImagePath(type) {
    switch (type) {
      case 'avatar':
        return DEFAULT_AVATAR_PATH;
      case 'ring':
        return DEFAULT_RING_PATH;
      case 'bg':
      case 'background':
        return DEFAULT_BG_PATH;
      default:
        return null;
    }
  }

  // Apply styling to trigger button
  function applyButtonStyling(triggerBtn, triggerRing, triggerIcon, styling) {
    const normalized = normalizeStyling(styling);
    const isFullLayout = normalized.visual_layout === 'Full';

    // For Full layout, button needs to accommodate text + icon
    if (isFullLayout) {
      // Remove fixed size constraints for Full layout - let it size based on content
      triggerBtn.style.setProperty('width', 'auto', 'important');
      triggerBtn.style.setProperty('height', 'auto', 'important');
      triggerBtn.style.setProperty('min-width', 'auto', 'important');
      triggerBtn.style.setProperty('min-height', 'auto', 'important');
      triggerBtn.style.setProperty('max-width', 'none', 'important');
      triggerBtn.style.setProperty('max-height', 'none', 'important');
      triggerBtn.style.setProperty('padding', '12px 16px', 'important');
      triggerBtn.style.setProperty('display', 'flex', 'important');
      triggerBtn.style.setProperty('align-items', 'center', 'important');
      triggerBtn.style.setProperty('gap', '8px', 'important');
      triggerBtn.style.setProperty('flex-direction', 'row', 'important');

      // Ring should be hidden in Full layout
      triggerRing.style.setProperty('display', 'none', 'important');
      // Icon should be smaller in Full layout
      triggerIcon.style.setProperty('width', '20px', 'important');
      triggerIcon.style.setProperty('height', '20px', 'important');
      triggerIcon.style.setProperty('display', 'flex', 'important');
      triggerIcon.style.setProperty('align-items', 'center', 'important');
      triggerIcon.style.setProperty('justify-content', 'center', 'important');
      triggerIcon.style.setProperty('flex-shrink', '0', 'important');
    } else {
      // Compact layout - fixed size button
      const size = normalized.size;
      triggerBtn.style.setProperty('width', `${size}px`, 'important');
      triggerBtn.style.setProperty('height', `${size}px`, 'important');
      triggerBtn.style.setProperty('min-width', `${size}px`, 'important');
      triggerBtn.style.setProperty('min-height', `${size}px`, 'important');
      triggerBtn.style.setProperty('max-width', `${size}px`, 'important');
      triggerBtn.style.setProperty('max-height', `${size}px`, 'important');
      triggerBtn.style.setProperty('padding', '0', 'important');

      // Apply same size to ring and icon (they should fill the button)
      triggerRing.style.setProperty('width', `${size}px`, 'important');
      triggerRing.style.setProperty('height', `${size}px`, 'important');
      triggerRing.style.setProperty('display', 'block', 'important');
      triggerIcon.style.setProperty('width', `${size}px`, 'important');
      triggerIcon.style.setProperty('height', `${size}px`, 'important');
    }

    // Apply border radius (check if it's a circle)
    const radius = normalized.radius;
    const size = normalized.size;
    const isCircle = radius >= (size / 2) - 1;
    const borderRadius = isCircle ? '50%' : `${radius}px`;
    triggerBtn.style.borderRadius = isFullLayout ? `${radius}px` : borderRadius;
    triggerRing.style.borderRadius = borderRadius;
    triggerIcon.style.borderRadius = borderRadius;

    // Apply placement
    triggerBtn.style.top = 'auto';
    triggerBtn.style.bottom = 'auto';
    triggerBtn.style.left = 'auto';
    triggerBtn.style.right = 'auto';
    triggerBtn.style.transform = 'none';

    const placement = normalized.placement;
    const parts = placement.split('-');
    const vertical = parts[0]; // top, middle, bottom
    const horizontal = parts[1]; // left, center, right

    // Apply vertical position
    if (vertical === 'top') {
      triggerBtn.style.top = '20px';
    } else if (vertical === 'bottom') {
      triggerBtn.style.bottom = '20px';
    } else if (vertical === 'middle') {
      triggerBtn.style.top = '50%';
      triggerBtn.style.transform = 'translateY(-50%)';
    }

    // Apply horizontal position
    if (horizontal === 'left') {
      triggerBtn.style.left = '20px';
    } else if (horizontal === 'right') {
      triggerBtn.style.right = '20px';
    } else if (horizontal === 'center') {
      triggerBtn.style.left = '50%';
      triggerBtn.style.transform = vertical === 'middle'
        ? 'translate(-50%, -50%)'
        : 'translateX(-50%)';
    }

    // Apply background color (use colors.background for button background)
    const avatarType = normalized.avatar.type;
    const hasImageUrl = (avatarType === 'Link' || avatarType === 'Image') && normalized.avatar.url;
    const bgColor = normalized.colors.background;

    // Always apply background to the button itself so Compact and Full layouts
    // match Flutter: solid background from JSON, never transparent.
    triggerBtn.style.setProperty('background', bgColor, 'important');
    triggerBtn.style.setProperty('background-color', bgColor, 'important');

    // Ring and icon sit on top, keep their backgrounds transparent
    triggerRing.style.setProperty('background', 'transparent', 'important');
    triggerRing.style.setProperty('background-color', 'transparent', 'important');
    triggerIcon.style.setProperty('background', 'transparent', 'important');
    triggerIcon.style.setProperty('background-color', 'transparent', 'important');

    // Set icon color using notif_icon; hide icon only if using image/link avatar
    triggerIcon.style.color = hasImageUrl ? 'transparent' : normalized.colors.notif_icon;

    // Apply icon or image
    const iconSvg = getIconSvg(normalized);
    triggerIcon.innerHTML = iconSvg;

    // For Full layout, add button label text (icon first, then label)
    if (isFullLayout) {
      const buttonLabel = normalized.button_label || 'Call me';
      // Check if label already exists
      let labelElement = triggerBtn.querySelector('.voysta-button-label');
      if (!labelElement) {
        labelElement = document.createElement('span');
        labelElement.className = 'voysta-button-label';
        labelElement.style.color = normalized.colors.notif_icon;
        labelElement.style.fontSize = '14px';
        labelElement.style.fontWeight = '500';
        labelElement.style.fontFamily = 'Inter, system-ui, -apple-system, sans-serif';
        labelElement.style.whiteSpace = 'nowrap';
        // Insert label right after icon (icon first, then label)
        // The button structure is: triggerRing -> triggerIcon -> (label should go here)
        if (triggerIcon && triggerIcon.parentNode === triggerBtn) {
          // Insert after triggerIcon
          const nextSibling = triggerIcon.nextSibling;
          if (nextSibling) {
            triggerBtn.insertBefore(labelElement, nextSibling);
          } else {
            // If icon is the last child, append label after it
            triggerBtn.appendChild(labelElement);
          }
        } else {
          // Fallback: append to button
          triggerBtn.appendChild(labelElement);
        }
      }
      labelElement.textContent = buttonLabel;
      labelElement.style.color = normalized.colors.notif_icon;
      labelElement.style.transition = 'color 0.2s ease';

      // Ensure icon comes before label in DOM order (for flexbox)
      // If somehow the order is wrong, fix it
      if (triggerIcon && labelElement && triggerIcon.parentNode === triggerBtn && labelElement.parentNode === triggerBtn) {
        const iconIndex = Array.from(triggerBtn.children).indexOf(triggerIcon);
        const labelIndex = Array.from(triggerBtn.children).indexOf(labelElement);
        if (labelIndex < iconIndex) {
          // Label is before icon, move it after icon
          triggerBtn.insertBefore(labelElement, triggerIcon.nextSibling);
        }
      }

      // Add hover effect for Full layout button (icon and label change color on hover)
      triggerIcon.style.transition = 'color 0.2s ease';
      triggerBtn.onmouseenter = () => {
        triggerIcon.style.color = normalized.colors.notif_icon_hover;
        labelElement.style.color = normalized.colors.notif_icon_hover;
      };
      triggerBtn.onmouseleave = () => {
        triggerIcon.style.color = normalized.colors.notif_icon;
        labelElement.style.color = normalized.colors.notif_icon;
      };
    } else {
      // Remove label if switching from Full to Compact
      const labelElement = triggerBtn.querySelector('.voysta-button-label');
      if (labelElement) {
        labelElement.remove();
      }

      // For Compact layout, add hover effect for icon only
      triggerIcon.style.transition = 'color 0.2s ease';
      triggerBtn.onmouseenter = () => {
        triggerIcon.style.color = normalized.colors.notif_icon_hover;
      };
      triggerBtn.onmouseleave = () => {
        triggerIcon.style.color = normalized.colors.notif_icon;
      };
    }

    return normalized;
  }

  // ============================================================================
  // Icon Helper - Solar Icons via @iconify-json/solar
  // ============================================================================
  // Flutter saves the actual Solar Icons name (e.g., 'phoneCalling', 'chatRoundCall')
  // in widget_styling.avatar.icon_name
  // We use @iconify-json/solar CDN to load the icon SVG data dynamically

  // Iconify API base URL
  const ICONIFY_API = 'https://api.iconify.design';

  // Cache for loaded icon data
  const iconCache = new Map();

  // Convert camelCase to kebab-case (e.g., 'phoneCalling' -> 'phone-calling')
  function camelToKebab(str) {
    return str.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
  }

  // Load icon from Iconify CDN
  async function loadIconFromIconify(iconName) {
    // Check cache first
    if (iconCache.has(iconName)) {
      return iconCache.get(iconName);
    }

    try {
      // Solar Icons use kebab-case in Iconify API
      // Try multiple formats:
      // 1. kebab-case: solar/phone-calling.svg
      // 2. kebab-case with -outline suffix: solar/phone-calling-outline.svg
      // 3. original camelCase: solar/phoneCalling.svg

      const kebabName = camelToKebab(iconName);
      const urls = [
        `${ICONIFY_API}/solar/${kebabName}.svg`,
        `${ICONIFY_API}/solar/${kebabName}-outline.svg`,
        `${ICONIFY_API}/solar/${iconName}.svg`,
        `${ICONIFY_API}/solar/${iconName}-outline.svg`,
      ];

      let lastError = null;
      for (const url of urls) {
        try {
          const response = await fetch(url);
          if (response.ok) {
            const svgText = await response.text();
            iconCache.set(iconName, svgText);
            console.log(`Voysta embed: Loaded icon ${iconName} from ${url}`);
            return svgText;
          }
        } catch (error) {
          lastError = error;
          continue;
        }
      }

      throw new Error(`Failed to load icon: ${iconName} (tried ${urls.join(', ')})`);
    } catch (error) {
      console.error(`Voysta embed: Error loading icon ${iconName}:`, error);
      // Return fallback icon
      return getFallbackIcon(iconName);
    }
  }

  // Get fallback icon SVG (for offline/error cases)
  function getFallbackIcon(iconName) {
    const iconSize = 24; // Default size, will be scaled by CSS
    // Basic phone icon as fallback
    return `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="width: ${iconSize}px; height: ${iconSize}px;">
      <path d="M3 5.5C3 14.06 9.94 21 18.5 21c.386 0 .77-.014 1.148-.041.955-.068 1.852-.68 1.852-1.636v-2.614a1.5 1.5 0 0 0-1.05-1.435l-2.01-.603a1.5 1.5 0 0 0-1.792.619l-.297.445a1.5 1.5 0 0 1-2.194.402l-2.883-2.116a1.5 1.5 0 0 1-.188-2.126l.297-.445a1.5 1.5 0 0 0 .188-1.792l-.603-2.01A1.5 1.5 0 0 0 9.75 3H7.136c-.956 0-1.568.897-1.636 1.852C5.514 4.73 5.5 5.114 5.5 5.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`;
  }

  // Get icon SVG based on styling
  // Uses icon_name from Flutter (e.g., 'phoneCalling') to load from Iconify CDN
  // Returns a placeholder that gets updated asynchronously with the actual SVG
  function getIconSvg(styling) {
    const normalized = normalizeStyling(styling);
    const avatarType = normalized.avatar.type;
    const iconSize = Math.round(normalized.size * 0.4375); // ~43.75% of button size

    // Handle different avatar types
    if (avatarType === 'Icon') {
      // Get icon name from styling (e.g., 'phoneCalling', 'chatRoundCall', 'phone', 'userSpeak)
      // Support both new format (icon_name) and old format (icon_type) for backward compatibility
      let iconName = normalized.avatar.icon_name;

      // Backward compatibility: map old icon_type to icon_name
      if (!iconName && normalized.avatar.icon_type) {
        const iconTypeMap = {
          'phone': 'phoneCalling',
          'chat': 'chatRoundCall',
          'phone-arrow': 'phone',
          'person-arrow': 'userSpeak',
        };
        iconName = iconTypeMap[normalized.avatar.icon_type] || 'phoneCalling';
      }

      // Default to phoneCalling if no icon name provided
      iconName = iconName || 'phoneCalling';

      // Convert camelCase to kebab-case for Iconify API
      const kebabName = camelToKebab(iconName);

      // Create a unique ID for this icon element
      const iconId = `voysta-icon-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

      // Load icon asynchronously and update the DOM
      loadIconFromIconify(iconName).then(svgText => {
        // Parse and update the SVG with correct size and color
        const parser = new DOMParser();
        const svgDoc = parser.parseFromString(svgText, 'image/svg+xml');
        const svgElement = svgDoc.documentElement;

        // Set size and color
        svgElement.setAttribute('width', iconSize);
        svgElement.setAttribute('height', iconSize);
        svgElement.setAttribute('style', `width: ${iconSize}px; height: ${iconSize}px;`);
        svgElement.setAttribute('fill', 'none');
        svgElement.setAttribute('stroke', 'currentColor');
        svgElement.setAttribute('stroke-width', '1.5');
        svgElement.setAttribute('stroke-linecap', 'round');
        svgElement.setAttribute('stroke-linejoin', 'round');

        // Find and update the icon element in the DOM (search in shadow root if needed)
        const iconElement = document.querySelector(`#${iconId}`) ||
          (document.querySelector('#voysta-embed-wrapper')?.shadowRoot?.querySelector(`#${iconId}`));
        if (iconElement && iconElement.parentElement) {
          iconElement.outerHTML = svgElement.outerHTML;
        }
      }).catch(error => {
        console.error('Voysta embed: Failed to load icon:', error);
        // On error, replace with fallback
        const iconElement = document.querySelector(`#${iconId}`) ||
          (document.querySelector('#voysta-embed-wrapper')?.shadowRoot?.querySelector(`#${iconId}`));
        if (iconElement && iconElement.parentElement) {
          iconElement.outerHTML = getFallbackIcon(iconName);
        }
      });

      // Return placeholder SVG that will be replaced
      return `<svg id="${iconId}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="width: ${iconSize}px; height: ${iconSize}px;">
        <path d="M3 5.5C3 14.06 9.94 21 18.5 21c.386 0 .77-.014 1.148-.041.955-.068 1.852-.68 1.852-1.636v-2.614a1.5 1.5 0 0 0-1.05-1.435l-2.01-.603a1.5 1.5 0 0 0-1.792.619l-.297.445a1.5 1.5 0 0 1-2.194.402l-2.883-2.116a1.5 1.5 0 0 1-.188-2.126l.297-.445a1.5 1.5 0 0 0 .188-1.792l-.603-2.01A1.5 1.5 0 0 0 9.75 3H7.136c-.956 0-1.568.897-1.636 1.852C5.514 4.73 5.5 5.114 5.5 5.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    } else if (avatarType === 'Link') {
      // For Link type, show the image from URL directly (same as Image type)
      const imageUrl = normalized.avatar.url;
      if (imageUrl) {
        // Return img tag for image from link
        return `<img src="${imageUrl}" alt="Avatar" style="width: 100%; height: 100%; object-fit: cover; border-radius: inherit;" onerror="this.style.display='none'; this.parentElement.innerHTML='<svg viewBox=\\'0 0 24 24\\' fill=\\'none\\' stroke=\\'currentColor\\' stroke-width=\\'1.5\\' stroke-linecap=\\'round\\' stroke-linejoin=\\'round\\' style=\\'width: ${iconSize}px; height: ${iconSize}px;\\'><path d=\\'M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z\\'/></svg>';">`;
      } else {
        // Default link icon if no URL
        return `
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="width: ${iconSize}px; height: ${iconSize}px;">
            <path d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z"/>
          </svg>
        `;
      }
    } else if (avatarType === 'Image') {
      const imageUrl = normalized.avatar.url;
      if (imageUrl) {
        // Return img tag for image
        return `<img src="${imageUrl}" alt="Avatar" style="width: 100%; height: 100%; object-fit: cover; border-radius: inherit;" onerror="this.style.display='none'; this.parentElement.innerHTML='<svg viewBox=\\'0 0 24 24\\' fill=\\'none\\' stroke=\\'currentColor\\' stroke-width=\\'1.5\\' stroke-linecap=\\'round\\' stroke-linejoin=\\'round\\' style=\\'width: ${iconSize}px; height: ${iconSize}px;\\'><path d=\\'M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z\\'/></svg>';">`;
      } else {
        // Default image icon if no URL
        return `
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="width: ${iconSize}px; height: ${iconSize}px;">
            <path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z"/>
          </svg>
        `;
      }
    }

    // Default phone icon fallback (Solar Icons style)
    return `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="width: ${iconSize}px; height: ${iconSize}px;">
        <path d="M3 5.5C3 14.06 9.94 21 18.5 21c.386 0 .77-.014 1.148-.041.955-.068 1.852-.68 1.852-1.636v-2.614a1.5 1.5 0 0 0-1.05-1.435l-2.01-.603a1.5 1.5 0 0 0-1.792.619l-.297.445a1.5 1.5 0 0 1-2.194.402l-2.883-2.116a1.5 1.5 0 0 1-.188-2.126l.297-.445a1.5 1.5 0 0 0 .188-1.792l-.603-2.01A1.5 1.5 0 0 0 9.75 3H7.136c-.956 0-1.568.897-1.636 1.852C5.514 4.73 5.5 5.114 5.5 5.5"/>
        <path d="M15.5 3.5v4m0 0l2-2m-2 2l-2-2"/>
      </svg>
    `;
  }

  // Get end-call icon SVG based on icon name and size (Solar Icons via Iconify)
  function getEndIconSvg(iconName, iconSize) {
    // Default to call_end if not provided
    iconName = iconName || 'call_end';

    // Create unique ID for the icon placeholder
    const iconId = `voysta-end-icon-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

    // Load icon asynchronously and update the DOM
    loadIconFromIconify(iconName).then(svgText => {
      const parser = new DOMParser();
      const svgDoc = parser.parseFromString(svgText, 'image/svg+xml');
      const svgElement = svgDoc.documentElement;

      // Set size and color
      svgElement.setAttribute('width', iconSize);
      svgElement.setAttribute('height', iconSize);
      svgElement.setAttribute('style', `width: ${iconSize}px; height: ${iconSize}px;`);
      svgElement.setAttribute('fill', 'none');
      svgElement.setAttribute('stroke', 'currentColor');
      svgElement.setAttribute('stroke-width', '1.5');
      svgElement.setAttribute('stroke-linecap', 'round');
      svgElement.setAttribute('stroke-linejoin', 'round');

      // Replace placeholder in shadow DOM
      const wrapper = document.querySelector('#voysta-embed-wrapper');
      const iconElement = wrapper?.shadowRoot?.querySelector(`#${iconId}`);
      if (iconElement && iconElement.parentElement) {
        iconElement.outerHTML = svgElement.outerHTML;
      }
    }).catch(error => {
      console.error('Voysta embed: Failed to load end button icon:', error);
      const wrapper = document.querySelector('#voysta-embed-wrapper');
      const iconElement = wrapper?.shadowRoot?.querySelector(`#${iconId}`);
      if (iconElement && iconElement.parentElement) {
        iconElement.outerHTML = getFallbackIcon(iconName);
      }
    });

    // Return placeholder SVG that will be replaced
    return `<svg id="${iconId}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="width: ${iconSize}px; height: ${iconSize}px;">
      <path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.69.28-.26 0-.51-.1-.69-.28L.28 13.1c-.18-.18-.28-.43-.28-.69 0-.26.1-.51.28-.69C3.34 8.78 7.46 7 12 7s8.66 1.78 11.72 4.72c.18.18.28.43.28.69 0 .26-.1.51-.28.69l-2.12 2.12c-.18.18-.43.28-.69.28-.26 0-.51-.1-.69-.28-.79-.73-1.68-1.36-2.66-1.85-.33-.16-.56-.51-.56-.9v-3.1C15.15 9.25 13.6 9 12 9z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`;
  }

  // ============================================================================
  // UI Updates
  // ============================================================================



  // Particle Animation (User Provided)
  function startParticleAnimation(container, size) {
    if (!container) return null;

    // Clear container
    container.innerHTML = '';

    const M = Math;
    const PI = M.PI;
    const TWOPI = PI * 2;
    const HALFPI = PI / 2;

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');

    // User code uses width=350, so we keep high internal resolution
    // but scale it down via CSS to match the button size.
    const width = canvas.width = 350;
    const height = canvas.height = 350;
    const cx = width / 2;
    const cy = height / 2;
    const count = 40;
    const sizeBase = 0.1;
    const sizeDiv = 5;
    let tick = 0;

    // Scale canvas to fit button size (e.g. 40px)
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    canvas.style.display = 'block';

    container.appendChild(canvas);

    ctx.translate(cx, cy);

    let animationId;

    function loop() {
      animationId = requestAnimationFrame(loop);
      ctx.clearRect(-width / 2, -height / 2, width, height);
      ctx.fillStyle = '#fff';

      let angle = tick / 8;
      let radius = -50 + M.sin(tick / 15) * 100;
      let size;

      for (let i = 0; i < count; i++) {
        angle += PI / 64;
        radius += i / 30;
        size = sizeBase + i / sizeDiv;

        ctx.beginPath();
        ctx.arc(M.cos(angle) * radius, M.sin(angle) * radius, size, 0, TWOPI, false);
        ctx.fillStyle = 'hsl(200, 70%, 50%)'; // Blue
        ctx.fill();

        ctx.beginPath();
        ctx.arc(M.cos(angle) * -radius, M.sin(angle) * -radius, size, 0, TWOPI, false);
        ctx.fillStyle = 'hsl(320, 70%, 50%)'; // Pink
        ctx.fill();

        ctx.beginPath();
        ctx.arc(M.cos(angle + HALFPI) * radius, M.sin(angle + HALFPI) * radius, size, 0, TWOPI, false);
        ctx.fillStyle = 'hsl(60, 70%, 50%)'; // Yellow
        ctx.fill();

        ctx.beginPath();
        ctx.arc(M.cos(angle + HALFPI) * -radius, M.sin(angle + HALFPI) * -radius, size, 0, TWOPI);
        ctx.fillStyle = 'hsl(0, 0%, 100%)'; // White
        ctx.fill();
      }

      tick++;
    }

    loop();

    return function stop() {
      cancelAnimationFrame(animationId);
      if (container.contains(canvas)) {
        container.removeChild(canvas);
      }
    };
  }

  function updateUI(ui) {
    // Get normalized styling (with defaults)
    const styling = normalizeStyling(config.widgetStyling);
    const defaultColor = styling.colors.background;
    const connectingColor = styling.colors.notif_icon;
    const connectedColor = styling.colors.notif_icon_hover;
    const iconSize = Math.round(styling.size * 0.4375);

    // Update trigger button - keep original color, don't change after clicking
    // Always use the original background color from styling (never transparent)
    const avatarType = styling.avatar.type;
    const hasImageUrl = (avatarType === 'Link' || avatarType === 'Image') && styling.avatar.url;
    const bgColor = defaultColor;
    const iconColor = styling.colors.notif_icon;
    const isFullLayout = styling.visual_layout === 'Full';

    // Always keep the button with original background color (don't change on click/connect)
    ui.triggerBtn.style.setProperty('background', bgColor, 'important');
    ui.triggerBtn.style.setProperty('background-color', bgColor, 'important');

    // Ring and icon backgrounds should be transparent overlays
    ui.triggerRing.style.setProperty('background', 'transparent', 'important');
    ui.triggerRing.style.setProperty('background-color', 'transparent', 'important');
    ui.triggerRing.style.opacity = '1';
    ui.triggerIcon.style.setProperty('background', 'transparent', 'important');
    ui.triggerIcon.style.setProperty('background-color', 'transparent', 'important');
    ui.triggerIcon.style.opacity = '1';
    ui.triggerIcon.style.color = hasImageUrl ? 'transparent' : iconColor;
    ui.triggerIcon.style.transition = 'color 0.2s ease';

    // Update aria-label based on state
    if (state.isConnected) {
      ui.triggerBtn.setAttribute('aria-label', 'End call');
    } else if (state.isConnecting) {
      ui.triggerBtn.setAttribute('aria-label', 'Connecting...');
    } else {
      ui.triggerBtn.setAttribute('aria-label', 'Start voice call');
    }

    // For Full layout, update label text color if it exists and ensure icon comes first
    if (isFullLayout) {
      const labelElement = ui.triggerBtn.querySelector('.voysta-button-label');
      if (labelElement) {
        labelElement.style.color = iconColor;
        labelElement.style.transition = 'color 0.2s ease';
        // Ensure icon comes before label in DOM order
        if (ui.triggerIcon && labelElement && ui.triggerIcon.parentNode === ui.triggerBtn && labelElement.parentNode === ui.triggerBtn) {
          const iconIndex = Array.from(ui.triggerBtn.children).indexOf(ui.triggerIcon);
          const labelIndex = Array.from(ui.triggerBtn.children).indexOf(labelElement);
          if (labelIndex < iconIndex) {
            // Label is before icon, move it after icon
            ui.triggerBtn.insertBefore(labelElement, ui.triggerIcon.nextSibling);
          }
        }

        // Set up hover effect for Full layout (icon and label change color on hover)
        ui.triggerBtn.onmouseenter = () => {
          ui.triggerIcon.style.color = styling.colors.notif_icon_hover;
          labelElement.style.color = styling.colors.notif_icon_hover;
        };
        ui.triggerBtn.onmouseleave = () => {
          ui.triggerIcon.style.color = iconColor;
          labelElement.style.color = iconColor;
        };
      }
    } else {
      // For Compact layout, set up hover effect for icon only
      ui.triggerBtn.onmouseenter = () => {
        ui.triggerIcon.style.color = styling.colors.notif_icon_hover;
      };
      ui.triggerBtn.onmouseleave = () => {
        ui.triggerIcon.style.color = iconColor;
      };
    }

    // Use icon from styling (not hardcoded phone icon)
    // When connecting (before call started), show spinner on floating button
    // When popup open or connected, show Down/Up Arrow to minimize/restore
    if (state.isConnecting && !state.popupOpen) {
      const btnSize = styling.size || DEFAULT_STYLING.size;
      const iconSize = Math.round(btnSize * 0.4375);
      const strokeColor = (styling.colors && styling.colors.notif_icon) ? styling.colors.notif_icon : '#818CF8';
      ui.triggerIcon.innerHTML = `<svg width="${iconSize}" height="${iconSize}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="width: ${iconSize}px; height: ${iconSize}px; animation: voysta-spin 0.8s linear infinite;">
<circle cx="12" cy="12" r="10" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" stroke-dasharray="32" stroke-dashoffset="12"/>
</svg>`;
    } else if (state.popupOpen || state.isConnected || state.isConnecting) {
      // Popup open (call active/connecting): Down Arrow to minimize; else Up Arrow to restore
      const btnSize = styling.size || DEFAULT_STYLING.size;
      const iconSize = Math.round(btnSize * 0.4375);
      const arrowPath = state.popupOpen
        ? 'M15.7185 7.44531L9.92763 12.4089L4.13672 7.44531' // Down
        : 'M15.7185 12.5547L9.92763 7.5911L4.13672 12.5547'; // Up (Flipped)
      ui.triggerIcon.innerHTML = `<svg width="${iconSize}" height="${iconSize}" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" style="width: ${iconSize}px; height: ${iconSize}px;">
<path d="${arrowPath}" stroke="#818CF8" stroke-width="1.24" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
    } else {
      ui.triggerIcon.innerHTML = getIconSvg(styling);
    }

    // Panel (in-call UI) styling and visibility
    const panelStyling = styling.panel || DEFAULT_STYLING.panel;
    // Use panel.size directly (should be between 280-480, but use as-is from styling)
    const panelWidth = panelStyling.size || DEFAULT_STYLING.panel.size;
    const panelRadius = panelStyling.radius !== undefined ? panelStyling.radius : DEFAULT_STYLING.panel.radius;

    ui.popup.style.width = `${panelWidth}px`;
    ui.popup.style.height = `335px`;
    ui.popup.style.borderRadius = `${panelRadius}px`;

    // Position panel relative to trigger placement (panel above button)
    const placementParts = styling.placement.split('-');
    const verticalPos = placementParts[0]; // top, middle, bottom
    const horizontalPos = placementParts[1]; // left, center, right

    ui.popup.style.top = 'auto';
    ui.popup.style.bottom = 'auto';
    ui.popup.style.left = 'auto';
    ui.popup.style.right = 'auto';
    ui.popup.style.transform = 'translateY(8px)';

    // Calculate dynamic offset based on button size + fixed margin + gap
    const BUTTON_MARGIN = 20; // Hardcoded in applyButtonStyling
    const POPUP_GAP = 16; // Minimum space between button and popup
    const verticalOffset = BUTTON_MARGIN + styling.size + POPUP_GAP;

    // Vertical position: panel above/below button (ensuring gap)
    if (verticalPos === 'top') {
      ui.popup.style.top = `${verticalOffset}px`;
    } else if (verticalPos === 'bottom') {
      ui.popup.style.bottom = `${verticalOffset}px`;
    } else if (verticalPos === 'middle') {
      ui.popup.style.top = '50%';
      ui.popup.style.transform = 'translate(-50%, -50%)';
    }

    // Dynamic Animation Origin & Direction (User Request)
    // 1. Transform Origin: Match placement (e.g. bottom-right)
    const vOrigin = verticalPos === 'middle' ? 'center' : verticalPos;
    const hOrigin = horizontalPos === 'center' ? 'center' : horizontalPos;
    // Note: 'middle' translates to 'center' for CSS origin
    ui.popup.style.transformOrigin = `${vOrigin} ${hOrigin}`;

    // 2. Animation Direction: Slide DOWN from top, UP from bottom
    // Default is 20px (slide up), so for top we want -20px (slide down)
    const animY = verticalPos === 'top' ? '-20px' : '20px';
    ui.popup.style.setProperty('--voysta-anim-y', animY);

    // Horizontal position
    if (horizontalPos === 'left') {
      ui.popup.style.left = '20px';
    } else if (horizontalPos === 'right') {
      ui.popup.style.right = '20px';
    } else if (horizontalPos === 'center') {
      ui.popup.style.left = '50%';
      ui.popup.style.transform = verticalPos === 'middle'
        ? 'translate(-50%, -50%)'
        : 'translate(-50%, 8px)';
    }

    // Panel background according to background_type
    // If there's an error, show white background and hide all panel content
    if (state.error) {
      // Error state: white background for entire panel
      if (ui.popupContent) {
        ui.popupContent.style.setProperty('background', '#ffffff', 'important');
        ui.popupContent.style.setProperty('background-color', '#ffffff', 'important');
        ui.popupContent.style.setProperty('background-image', 'none', 'important');
      }
      ui.popup.style.setProperty('background', '#ffffff', 'important');
      ui.popup.style.setProperty('background-color', '#ffffff', 'important');
      if (ui.errorDiv) {
        const errBg = window.matchMedia('(prefers-color-scheme: dark)').matches ? '#1a1a1a' : '#ffffff';
        ui.errorDiv.style.setProperty('background', errBg, 'important');
        ui.errorDiv.style.setProperty('background-color', errBg, 'important');
        ui.errorDiv.style.setProperty('backdrop-filter', 'none', 'important');
        ui.errorDiv.style.setProperty('-webkit-backdrop-filter', 'none', 'important');
      }
    } else {
      // Normal state: apply styling based on background_type
      // Use normalized styling which already has background_url set correctly
      const bgType = panelStyling.background_type || DEFAULT_STYLING.panel.background_type;
      const bgColor = panelStyling.background_color || DEFAULT_STYLING.panel.background_color;
      // Use the normalized background_url (already set to DEFAULT_BG_PATH if Image without URL)
      const bgUrl = panelStyling.background_url || DEFAULT_BG_PATH;

      if (bgType === 'Color') {
        ui.popup.style.setProperty('background', bgColor, 'important');
        ui.popup.style.setProperty('background-color', bgColor, 'important');
        ui.popup.style.setProperty('background-image', 'none', 'important');
        ui.popup.style.setProperty('background-size', 'auto', 'important');
        // Make content transparent for color background
        if (ui.popupContent) {
          ui.popupContent.style.setProperty('background', 'transparent', 'important');
          ui.popupContent.style.setProperty('background-color', 'transparent', 'important');
        }
      } else {
        // Default, Image, Link all use background image
        // Ensure we have a valid URL
        const finalBgUrl = bgUrl || DEFAULT_BG_PATH;

        console.log('Voysta embed: Setting panel background image:', {
          bgType,
          bgUrl,
          finalBgUrl,
          hasPopup: !!ui.popup,
          hasPopupContent: !!ui.popupContent
        });

        // Preload the image to ensure it loads before displaying
        const img = new Image();
        img.onload = function () {
          console.log('Voysta embed: Panel background image loaded successfully:', finalBgUrl);
          // Apply background to popup (main container)
          if (ui.popup) {
            ui.popup.style.setProperty('background', `url('${finalBgUrl}')`, 'important');
            ui.popup.style.setProperty('background-color', 'transparent', 'important');
            ui.popup.style.setProperty('background-image', `url('${finalBgUrl}')`, 'important');
            ui.popup.style.setProperty('background-size', 'cover', 'important');
            ui.popup.style.setProperty('background-position', 'center', 'important');
            ui.popup.style.setProperty('background-repeat', 'no-repeat', 'important');
            ui.popup.style.setProperty('overflow', 'hidden', 'important');
          }

          // Apply background to popupContent (the element that fills the panel)
          if (ui.popupContent) {
            ui.popupContent.style.setProperty('background', `url('${finalBgUrl}')`, 'important');
            ui.popupContent.style.setProperty('background-color', 'transparent', 'important');
            ui.popupContent.style.setProperty('background-image', `url('${finalBgUrl}')`, 'important');
            ui.popupContent.style.setProperty('background-size', 'cover', 'important');
            ui.popupContent.style.setProperty('background-position', 'center', 'important');
            ui.popupContent.style.setProperty('background-repeat', 'no-repeat', 'important');
          }
        };
        img.onerror = function () {
          console.error('Voysta embed: Failed to load panel background image:', finalBgUrl);
          // Fallback to default if custom image fails
          if (finalBgUrl !== DEFAULT_BG_PATH) {
            console.log('Voysta embed: Falling back to default background:', DEFAULT_BG_PATH);
            const fallbackImg = new Image();
            fallbackImg.onload = function () {
              if (ui.popup) {
                ui.popup.style.setProperty('background', `url('${DEFAULT_BG_PATH}')`, 'important');
                ui.popup.style.setProperty('background-image', `url('${DEFAULT_BG_PATH}')`, 'important');
                ui.popup.style.setProperty('background-size', 'cover', 'important');
                ui.popup.style.setProperty('background-position', 'center', 'important');
                ui.popup.style.setProperty('background-repeat', 'no-repeat', 'important');
              }
              if (ui.popupContent) {
                ui.popupContent.style.setProperty('background', `url('${DEFAULT_BG_PATH}')`, 'important');
                ui.popupContent.style.setProperty('background-image', `url('${DEFAULT_BG_PATH}')`, 'important');
                ui.popupContent.style.setProperty('background-size', 'cover', 'important');
                ui.popupContent.style.setProperty('background-position', 'center', 'important');
                ui.popupContent.style.setProperty('background-repeat', 'no-repeat', 'important');
              }
            };
            fallbackImg.src = DEFAULT_BG_PATH;
          }
        };
        img.src = finalBgUrl;

        // Apply immediately (image may be cached)
        if (ui.popup) {
          ui.popup.style.setProperty('background', `url('${finalBgUrl}')`, 'important');
          ui.popup.style.setProperty('background-color', 'transparent', 'important');
          ui.popup.style.setProperty('background-image', `url('${finalBgUrl}')`, 'important');
          ui.popup.style.setProperty('background-size', 'cover', 'important');
          ui.popup.style.setProperty('background-position', 'center', 'important');
          ui.popup.style.setProperty('background-repeat', 'no-repeat', 'important');
          ui.popup.style.setProperty('overflow', 'hidden', 'important');
        }

        if (ui.popupContent) {
          ui.popupContent.style.setProperty('background', `url('${finalBgUrl}')`, 'important');
          ui.popupContent.style.setProperty('background-color', 'transparent', 'important');
          ui.popupContent.style.setProperty('background-image', `url('${finalBgUrl}')`, 'important');
          ui.popupContent.style.setProperty('background-size', 'cover', 'important');
          ui.popupContent.style.setProperty('background-position', 'center', 'important');
          ui.popupContent.style.setProperty('background-repeat', 'no-repeat', 'important');
        }

        // Ensure all child elements are transparent so background shows through
        if (ui.audioVisualizer) {
          ui.audioVisualizer.style.setProperty('background', 'transparent', 'important');
          ui.audioVisualizer.style.setProperty('background-color', 'transparent', 'important');
        }
        if (ui.errorDiv) {
          ui.errorDiv.style.setProperty('background', 'transparent', 'important');
          ui.errorDiv.style.setProperty('background-color', 'transparent', 'important');
        }
        if (ui.actionBar) {
          ui.actionBar.style.setProperty('background', 'transparent', 'important');
          ui.actionBar.style.setProperty('background-color', 'transparent', 'important');
        }
      }
    }

    // Avatar + ring inside panel, using audio visualizer as container
    const avatarRingEnabled = styling.avatar_ring_enabled;
    // Panel sheet avatar should always use the default avatar image (avatar.jpg),
    // floating button avatar is customized separately in the button styling.
    const avatarUrl = getDefaultImagePath('avatar');

    const ringContainer = ui.audioVisualizer.querySelector('#voysta-panel-avatar-ring');
    const avatarContainer = ui.audioVisualizer.querySelector('#voysta-panel-avatar');
    if (ringContainer && avatarContainer) {
      if (avatarRingEnabled) {
        const ringUrl = getDefaultImagePath('ring');
        ringContainer.style.backgroundImage = `url('${ringUrl}')`;
        ringContainer.style.backgroundSize = 'cover';
        ringContainer.style.backgroundPosition = 'center';
        ringContainer.style.backgroundRepeat = 'no-repeat';
      } else {
        ringContainer.style.backgroundImage = 'none';
      }

      avatarContainer.style.backgroundImage = `url('${avatarUrl}')`;
      avatarContainer.style.backgroundSize = 'cover';
      avatarContainer.style.backgroundPosition = 'center';
      avatarContainer.style.backgroundRepeat = 'no-repeat';
    }

    // Update agent name in panel
    const nameElement = ui.audioVisualizer?.querySelector('#voysta-panel-name');
    if (nameElement && config.agentName) {
      nameElement.textContent = config.agentName;
    }

    // Update status pill with timer only (Human-centric, neutral)
    const pill = ui.audioVisualizer ? ui.audioVisualizer.querySelector('#voysta-panel-talk-pill') : null;
    if (pill) {
      const timer = state.callDuration || '00:00';

      if (!state.callStartTime) {
        pill.innerText = 'Talk to interrupt';
      } else {
        pill.innerText = timer;
      }

      if (state.agentState === 'disconnecting') {
        pill.innerText = 'Call Ending...';
        pill.style.opacity = '1';
        pill.style.animation = 'none';
      } else if (state.agentState === 'thinking') {
        // Subtle pulse during thinking gaps, no text change
        pill.style.opacity = '0.8';
        pill.style.animation = 'voysta-pulse 1.5s infinite';
      } else {
        pill.style.animation = 'none';
        pill.style.opacity = '1';
      }
    }

    // End call button styling (inside panel)
    const endBtnStyling = styling.end_button || DEFAULT_STYLING.end_button;
    if (ui.disconnectBtn) {
      const endSize = endBtnStyling.size || DEFAULT_STYLING.end_button.size;
      ui.disconnectBtn.style.backgroundColor = endBtnStyling.background;
      ui.disconnectBtn.style.borderRadius = `${endBtnStyling.radius}px`;
      ui.disconnectBtn.style.color = endBtnStyling.text_icon;
      ui.disconnectBtn.style.width = `${endSize}px`;
      ui.disconnectBtn.style.height = `${endSize}px`;
      ui.disconnectBtn.style.minWidth = `${endSize}px`;
      ui.disconnectBtn.style.minHeight = `${endSize}px`;
      ui.disconnectBtn.style.padding = '0';
      ui.disconnectBtn.style.display = 'inline-flex';
      ui.disconnectBtn.style.alignItems = 'center';
      ui.disconnectBtn.style.justifyContent = 'center';
      ui.disconnectBtn.style.boxShadow = 'none';

      // Make it circular when radius >= size/2 (same logic as Flutter)
      if (endBtnStyling.radius >= endSize / 2) {
        ui.disconnectBtn.style.borderRadius = '50%';
      }

      // Render end-call icon using Solar icon (via Iconify), like floating button
      const endIconName = endBtnStyling.icon_name || 'call_end';
      const endIconSize = endSize * 0.5;
      ui.disconnectBtn.innerHTML = getEndIconSvg(endIconName, endIconSize);

      // Add hover effect for end button (not floating button)
      ui.disconnectBtn.onmouseenter = () => {
        ui.disconnectBtn.style.backgroundColor = endBtnStyling.background_hover;
        ui.disconnectBtn.style.color = endBtnStyling.text_icon_hover;
        ui.disconnectBtn.style.transition = 'all 0.2s ease';
      };
      ui.disconnectBtn.onmouseleave = () => {
        ui.disconnectBtn.style.backgroundColor = endBtnStyling.background;
        ui.disconnectBtn.style.color = endBtnStyling.text_icon;
      };

      // Also add transition for smooth hover effect
      ui.disconnectBtn.style.transition = 'all 0.2s ease';

      // Show end-call button immediately when popup is open (unless error)
      const showEndButton = state.popupOpen && !state.error;
      ui.disconnectBtn.style.display = showEndButton ? 'inline-flex' : 'none';

      // Toggle Loading Animation
      /*
      const loadingContainer = ui.shadowRoot.querySelector('#voysta-loading-container');

      if (loadingContainer) {
        // Match button dimensions
        loadingContainer.style.width = `${endSize}px`;
        loadingContainer.style.height = `${endSize}px`;

        // Show animation when connecting (before button appears)
        // Checks: popup is open, not connected yet, potentially connecting or just opened without room
        const shouldShowLoading = state.popupOpen && !state.isConnected;

        if (shouldShowLoading) {
          loadingContainer.style.display = 'flex';
          // ui.disconnectBtn.style.display = 'none'; // REMOVED: Keep button visible so user can cancel


          // Start animation if not running
          if (!stopLoadingAnimation) {
            stopLoadingAnimation = startParticleAnimation(loadingContainer, endSize);
          }
        } else {
          loadingContainer.style.display = 'none';

          // Stop animation if running
          if (stopLoadingAnimation) {
            stopLoadingAnimation(); // Stops loop and removes canvas
            stopLoadingAnimation = null;
          }
        }
      }
      */
    }


    // Show/hide panel based on popupOpen state
    if (state.popupOpen) {
      ui.popup.classList.add('open');
      ui.popup.style.display = 'flex';
    } else {
      ui.popup.classList.remove('open');
      ui.popup.style.display = 'none';
    }

    // Update error display
    if (state.error) {
      ui.errorDiv.classList.add('show');
      ui.errorDiv.querySelector('h3').textContent = state.error.title;
      ui.errorDiv.querySelector('p').textContent = state.error.description;
      const errBg = window.matchMedia('(prefers-color-scheme: dark)').matches ? '#1a1a1a' : '#ffffff';
      ui.errorDiv.style.setProperty('background', errBg, 'important');
      ui.errorDiv.style.setProperty('background-color', errBg, 'important');
      ui.errorDiv.style.setProperty('backdrop-filter', 'none', 'important');
      ui.errorDiv.style.setProperty('-webkit-backdrop-filter', 'none', 'important');
      // Hide panel content when error is shown
      if (ui.audioVisualizer) {
        ui.audioVisualizer.style.setProperty('display', 'none', 'important');
      }
      if (ui.disconnectBtn) {
        ui.disconnectBtn.style.setProperty('display', 'none', 'important');
      }
      if (ui.actionBar) {
        ui.actionBar.style.setProperty('display', 'none', 'important');
      }
    } else {
      ui.errorDiv.classList.remove('show');
      // Show panel content when no error
      if (ui.audioVisualizer) {
        ui.audioVisualizer.style.setProperty('display', 'flex', 'important');
      }
      if (ui.actionBar) {
        ui.actionBar.style.setProperty('display', 'flex', 'important');
      }
      // End button visibility is controlled by connection state (handled above)
    }

    // Update audio visualizer
    if (state.chatOpen) {
      ui.audioVisualizer.classList.add('chat-open');
    } else {
      ui.audioVisualizer.classList.remove('chat-open');
    }

    // Toggle wave animation - ONLY when agent is speaking
    // User requested animation only when speaking, not just connected
    if (state.agentState === 'speaking') {
      ui.audioVisualizer.classList.add('speaking');
      ui.audioVisualizer.classList.remove('call-ending');
    } else {
      // If was speaking and now stopped, or just connected but not speaking
      if (ui.audioVisualizer.classList.contains('speaking')) {
        // Transition out
        ui.audioVisualizer.classList.add('call-ending');
        ui.audioVisualizer.classList.remove('speaking');
        setTimeout(() => {
          ui.audioVisualizer.classList.remove('call-ending');
        }, 500);
      }
    }

    // No additional action-bar buttons: disconnect visibility handled above
  }

  // ============================================================================
  // Event Handlers
  // ============================================================================

  function setupEventHandlers(ui) {
    // Trigger button click - acts as start/end call button
    ui.triggerBtn.addEventListener('click', async () => {
      if (state.isAnimating) return;

      // If connected or connecting, treat this as End Call
      if (state.isConnected || state.isConnecting) {
        stopRinging();
        await disconnect();
        updateUI(ui);
        return;
      }

      // If not connected, start the call and open the panel (popup + end button show immediately)
      if (config.callEnabled === false) {
        setState({
          error: {
            title: 'Calls unavailable',
            description: 'No active subscription or minutes remaining. Visit Billing to continue.',
          },
        });
        updateUI(ui);
        return;
      }

      setState({ popupOpen: true, error: null });
      startRinging();
      updateUI(ui);

      // Fetch connection details and connect; keep floating button visible until connected
      try {
        // Start audio context on user interaction (required for audio playback)
        if (state.room) {
          try {
            await state.room.startAudio();
            console.log('Voysta embed: Audio context started');
          } catch (err) {
            console.warn('Voysta embed: Audio context start warning:', err);
          }
        }

        const details = await fetchConnectionDetails();
        setState({
          connectionDetails: details,
          roomIdentifier: details.roomIdentifier
        });

          if (state.room) {
            await connectToRoom();
          } else {
            console.warn('Voysta embed: Room not initialized yet, skipping connect. It will be available after init completes.');
            return;
          }
        } catch (error) {
          console.error('Voysta embed: Error in connect flow:', error);
          stopRinging();
          stopCallBackgroundMusic();
          setState({
            error: {
              title: 'Connection Error',
              description: error.message || 'Failed to start call',
            },
            popupOpen: false,
          });
        }
      updateUI(ui);
    });

    // Disconnect button (panel end-call) - disconnect() updates state and triggers UI refresh
    if (ui.disconnectBtn) {
      ui.disconnectBtn.addEventListener('click', () => {
        stopRinging();
        disconnect();
        updateUI(ui);
      });
    }

    // Listen for state changes
    on('popupOpen', () => updateUI(ui));
    on('error', () => {
      stopRinging();
      stopCallBackgroundMusic();
      updateUI(ui);
    });
    on('connection', () => updateUI(ui));
    on('agentState', () => {
      if (state.agentState === 'speaking' || state.agentState === 'listening' || state.agentState === 'thinking') {
        stopRinging();
      }
      updateUI(ui);
    });
    on('callDuration', () => updateUI(ui));
  }

  // ============================================================================
  // Initialization
  // ============================================================================

  async function init() {
    // Fetch widget styling first
    console.log('Voysta embed: Fetching widget styling...');
    const widgetStyling = await fetchWidgetStyling();
    if (config.callEnabled === false) {
      console.log('Voysta embed: Call button hidden — no subscription minutes available.');
      return;
    }
    // Normalize styling (apply defaults if null/undefined)
    config.widgetStyling = normalizeStyling(widgetStyling);
    console.log('Voysta embed: Normalized widget styling:', config.widgetStyling);

    // Create UI with styling (so button appears immediately with correct styling)
    console.log('Voysta embed: Creating UI with styling...');
    const ui = createUI(config.widgetStyling);
    setupEventHandlers(ui);
    updateUI(ui);

    // Load LiveKit SDK in background
    try {
      console.log('Voysta embed: Loading LiveKit SDK...');
      await loadLiveKitSDK();

      // Create room instance
      const room = new Room();
      setState({ room });

      // Audio rendering: Store audio elements for cleanup
      const audioElements = new Map(); // Track SID -> audio element

      // Setup room event handlers
      room.on(RoomEvent.Connected, () => {
        console.log('Voysta embed: Room connected event fired');
        stopRinging();
        startCallBackgroundMusic();
        setState({ isConnected: true, isConnecting: false });

        // Render any already-subscribed audio tracks
        room.remoteParticipants.forEach((participant) => {
          participant.audioTrackPublications.forEach((publication) => {
            if (publication.isSubscribed && publication.track) {
              const track = publication.track;
              if (track.kind === 'audio' && !audioElements.has(track.sid)) {
                console.log('Voysta embed: Rendering existing audio track from', participant.identity);

                const audioEl = document.createElement('audio');
                audioEl.autoplay = true;
                audioEl.playsInline = true;
                audioEl.style.display = 'none';
                audioEl.setAttribute('data-track-sid', track.sid);

                track.attach(audioEl);
                audioElements.set(track.sid, audioEl);
                document.body.appendChild(audioEl);

                audioEl.play().catch(err => {
                  console.warn('Voysta embed: Audio play failed:', err);
                });
              }
            }
          });
        });
      });

      room.on(RoomEvent.Disconnected, () => {
        console.log('Voysta embed: Room disconnected event fired');
        stopRinging();
        stopCallBackgroundMusic();

        // Clean up all audio elements
        audioElements.forEach((audioEl, trackSid) => {
          audioEl.remove();
        });
        audioElements.clear();

        setState({
          popupOpen: false,
          isConnected: false,
          isConnecting: false,
          agentState: 'disconnected',
        });
        // Refresh connection details for next call
        setState({
          connectionDetails: null,
          roomIdentifier: null
        });
      });

      room.on(RoomEvent.MediaDevicesError, (error) => {
        console.error('Voysta embed: Media device error:', error);
        setState({
          error: {
            title: 'Media Device Error',
            description: error.message || 'Error accessing media devices',
          },
        });
      });

      // Audio rendering: Attach remote audio tracks to audio elements
      room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
        if (track.kind === 'audio') {
          console.log('Voysta embed: Rendering audio track from', participant.identity, 'track SID:', track.sid);

          // Create audio element for this track
          const audioEl = document.createElement('audio');
          audioEl.autoplay = true;
          audioEl.playsInline = true;
          audioEl.style.display = 'none';
          audioEl.setAttribute('data-track-sid', track.sid);

          // Attach track to audio element
          track.attach(audioEl);

          // Store reference
          audioElements.set(track.sid, audioEl);

          // Add to document body (outside shadow DOM for better compatibility)
          document.body.appendChild(audioEl);

          // Play audio
          audioEl.play().catch(err => {
            console.warn('Voysta embed: Audio play failed (may need user interaction):', err);
            // Try again after a short delay
            setTimeout(() => {
              audioEl.play().catch(e => {
                console.warn('Voysta embed: Audio play retry failed:', e);
              });
            }, 100);
          });

          console.log('Voysta embed: Audio element created and attached for track:', track.sid);
        }
      });

      room.on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
        if (track.kind === 'audio') {
          console.log('Voysta embed: Removing audio track from', participant.identity, 'track SID:', track.sid);

          // Detach and remove audio element
          const audioEl = audioElements.get(track.sid);
          if (audioEl) {
            track.detach(audioEl);
            audioEl.pause();
            audioEl.srcObject = null;
            audioEl.remove();
            audioElements.delete(track.sid);
          }
        }
      });

      // Don't start audio automatically - wait for user interaction
      // Audio will be started when user clicks the button
      // room.startAudio(); // Commented out - will start on user interaction

      console.log('Voysta embed: LiveKit SDK loaded and room created');
    } catch (error) {
      console.error('Voysta embed: Failed to load LiveKit SDK:', error);
      setState({
        error: {
          title: 'SDK Load Error',
          description: 'Failed to load LiveKit SDK. Please refresh the page.',
        },
      });
      updateUI(ui);
    }
  }

  // Start initialization
  async function startInit() {
    try {
      console.log('Voysta embed: Starting initialization...');
      await init();
      console.log('Voysta embed: Initialization complete');
    } catch (error) {
      console.error('Voysta embed: Initialization failed:', error);
      // Show error in UI if possible
      const wrapper = document.getElementById('voysta-embed-wrapper');
      if (wrapper) {
        const shadowRoot = wrapper.shadowRoot;
        if (shadowRoot) {
          const errorDiv = shadowRoot.querySelector('#voysta-error');
          if (errorDiv) {
            errorDiv.classList.add('show');
            errorDiv.querySelector('h3').textContent = 'Initialization Error';
            errorDiv.querySelector('p').textContent = error.message || 'Failed to initialize embed';
          }
        }
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startInit);
  } else {
    startInit();
  }

})();


