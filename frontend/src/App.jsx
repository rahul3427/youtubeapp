import React, { useState, useEffect, useRef } from 'react';
import YouTube from 'react-youtube';
import io from 'socket.io-client';
import { FiSearch, FiPlus, FiTrash2, FiPlay, FiMusic, FiUsers, FiUser, FiRepeat, FiShuffle } from 'react-icons/fi';
import { extractYouTubeId, fetchVideoDetails } from './utils';
import './index.css';

// URL to the local backend
const SOCKET_SERVER_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3001';

function App() {
  const [isLoggedIn, setIsLoggedIn] = useState(() => {
    return localStorage.getItem('syncwatch_logged_in') === 'true';
  });
  const [userName, setUserName] = useState('');
  const [password, setPassword] = useState('');
  const [roomId, setRoomId] = useState(() => {
    return localStorage.getItem('syncwatch_room_id') || 'global';
  });
  const [loginError, setLoginError] = useState('');

  const [mode, setMode] = useState('alone'); // 'alone' or 'together'
  const [bucket, setBucket] = useState(() => {
    const saved = localStorage.getItem('syncwatch_bucket');
    return saved ? JSON.parse(saved) : [];
  });
  const [currentSongIndex, setCurrentSongIndex] = useState(-1);
  const [socket, setSocket] = useState(null);
  
  const [searchInput, setSearchInput] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [showDropdown, setShowDropdown] = useState(false);
  const [selectedVideo, setSelectedVideo] = useState(null);
  const [isAdding, setIsAdding] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const playerRef = useRef(null);
  const isSyncing = useRef(false);
  
  const [screenStream, setScreenStream] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);
  const videoRef = useRef(null);
  const peerConnections = useRef({});
  
  // Playback settings
  const [loopMode, setLoopMode] = useState('all'); // 'none', 'one', 'all'
  const [isShuffle, setIsShuffle] = useState(false);
  
  // Local playback state to avoid jumpiness
  const [isPlaying, setIsPlaying] = useState(false);

  // Initialize Socket using environment variable for deployment
  useEffect(() => {
    const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3001';
    const newSocket = io(backendUrl, {
      autoConnect: false
    });
    setSocket(newSocket);
    
    return () => newSocket.close();
  }, []);

  useEffect(() => {
    if (remoteStream && videoRef.current) {
      videoRef.current.srcObject = remoteStream;
    }
  }, [remoteStream]);

  // Handle Mode Change
  useEffect(() => {
    if (mode === 'together' && socket) {
      socket.connect();
      
      const savedRoomId = localStorage.getItem('syncwatch_room_id') || 'global';
      socket.emit('join_room', savedRoomId);
      
      const saved = localStorage.getItem('syncwatch_bucket');
      const localBucket = saved ? JSON.parse(saved) : [];
      socket.emit('request_sync', localBucket);
      
      socket.on('sync_state', async (state) => {
        setBucket(state.bucket);
        setCurrentSongIndex(state.currentSongIndex);
        setLoopMode(state.loopMode || 'all');
        setIsShuffle(state.isShuffle || false);
        if (state.currentPlaybackState.isPlaying && state.currentSongIndex !== -1) {
             setIsPlaying(true);
             if (playerRef.current) {
                isSyncing.current = true;
                playerRef.current.internalPlayer.seekTo(state.currentPlaybackState.timestamp, true);
                playerRef.current.internalPlayer.playVideo();
                setTimeout(() => { isSyncing.current = false; }, 1500);
             }
        }
      });
      
      socket.on('bucket_updated', (newBucket) => {
        setBucket(newBucket);
      });

      socket.on('user_searching', (query) => {
        setSearchInput(query);
      });
      
      socket.on('sync_playback', async (state) => {
        if (playerRef.current) {
          const currentTime = await playerRef.current.internalPlayer.getCurrentTime() || 0;
          const timeDiff = Math.abs(currentTime - state.timestamp);
          
          isSyncing.current = true;
          if (state.isPlaying) {
            setIsPlaying(true);
            if (timeDiff > 2) {
               playerRef.current.internalPlayer.seekTo(state.timestamp, true);
            }
            playerRef.current.internalPlayer.playVideo();
          } else {
            setIsPlaying(false);
            if (timeDiff > 2) {
               playerRef.current.internalPlayer.seekTo(state.timestamp, true);
            }
            playerRef.current.internalPlayer.pauseVideo();
          }
          setTimeout(() => { isSyncing.current = false; }, 1500);
        }
      });

      socket.on('playback_mode_updated', (modes) => {
        if (modes.loopMode !== undefined) setLoopMode(modes.loopMode);
        if (modes.isShuffle !== undefined) setIsShuffle(modes.isShuffle);
      });
      
      socket.on('play_song', (data) => {
        setCurrentSongIndex(data.currentSongIndex);
        setIsPlaying(data.currentPlaybackState.isPlaying);
      });
      
      socket.on('stop_playback', () => {
        setCurrentSongIndex(-1);
        setIsPlaying(false);
      });

      // WebRTC Event Listeners
      socket.on('screen_share_started', (broadcasterId) => {
         socket.emit('watcher_request', broadcasterId);
      });
      
      socket.on('screen_share_stopped', () => {
         setRemoteStream(null);
         if (videoRef.current) videoRef.current.srcObject = null;
         if (peerConnections.current['viewer']) {
             peerConnections.current['viewer'].close();
             delete peerConnections.current['viewer'];
         }
      });

      socket.on('watcher_request', async (viewerId) => {
         if (!screenStream) return;
         const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
         peerConnections.current[viewerId] = pc;
         screenStream.getTracks().forEach(t => pc.addTrack(t, screenStream));
         
         pc.onicecandidate = e => {
            if (e.candidate) socket.emit('screen_candidate', { target: viewerId, candidate: e.candidate });
         };
         
         const offer = await pc.createOffer();
         await pc.setLocalDescription(offer);
         socket.emit('screen_offer', { target: viewerId, offer });
      });
      
      socket.on('screen_offer', async ({ broadcasterId, offer }) => {
         const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
         peerConnections.current['viewer'] = pc;
         
         pc.ontrack = e => {
            setRemoteStream(e.streams[0]);
         };
         
         pc.onicecandidate = e => {
            if (e.candidate) socket.emit('screen_candidate', { target: broadcasterId, candidate: e.candidate });
         };
         
         await pc.setRemoteDescription(offer);
         const answer = await pc.createAnswer();
         await pc.setLocalDescription(answer);
         socket.emit('screen_answer', { target: broadcasterId, answer });
      });
      
      socket.on('screen_answer', async ({ viewerId, answer }) => {
         const pc = peerConnections.current[viewerId];
         if (pc) await pc.setRemoteDescription(answer);
      });
      
      socket.on('screen_candidate', ({ senderId, candidate }) => {
         const pc = peerConnections.current[senderId] || peerConnections.current['viewer'];
         if (pc) pc.addIceCandidate(new RTCIceCandidate(candidate));
      });
      
    } else if (mode === 'alone' && socket) {
      socket.disconnect();
      socket.off('sync_state');
      socket.off('bucket_updated');
      socket.off('playback_mode_updated');
      socket.off('play_song');
      socket.off('stop_playback');
      socket.off('user_searching');
      socket.off('sync_playback');
    }

    return () => {
      if (socket) {
        socket.off('sync_state');
        socket.off('bucket_updated');
        socket.off('playback_mode_updated');
        socket.off('play_song');
        socket.off('stop_playback');
        socket.off('user_searching');
        socket.off('sync_playback');
        socket.off('screen_share_started');
        socket.off('screen_share_stopped');
        socket.off('watcher_request');
        socket.off('screen_offer');
        socket.off('screen_answer');
        socket.off('screen_candidate');
      }
    }
  }, [mode, socket, screenStream]);

  const toggleLoopMode = () => {
    const nextMode = loopMode === 'none' ? 'all' : (loopMode === 'all' ? 'one' : 'none');
    if (mode === 'together') {
      socket.emit('set_playback_mode', { loopMode: nextMode });
    } else {
      setLoopMode(nextMode);
    }
  };

  const toggleShuffle = () => {
    const nextShuffle = !isShuffle;
    if (mode === 'together') {
      socket.emit('set_playback_mode', { isShuffle: nextShuffle });
    } else {
      setIsShuffle(nextShuffle);
    }
  };

  // Save standalone bucket to localStorage
  useEffect(() => {
    localStorage.setItem('syncwatch_bucket', JSON.stringify(bucket));
  }, [bucket]);

  // Live search debounce effect
  useEffect(() => {
    if (!searchInput || searchInput.trim().length === 0) {
      setSearchResults([]);
      setShowDropdown(false);
      return;
    }

    const timer = setTimeout(async () => {
      // Don't search if it's likely a direct URL
      if (searchInput.includes('youtube.com') || searchInput.includes('youtu.be')) return;
      
      setIsSearching(true);
      try {
        const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:3001';
        const res = await fetch(`${backendUrl}/api/search?q=${encodeURIComponent(searchInput)}`);
        const data = await res.json();
        setSearchResults(data);
        setShowDropdown(true);
      } catch (err) {
        console.error("Failed to search", err);
      }
      setIsSearching(false);
    }, 500);

    return () => clearTimeout(timer);
  }, [searchInput]);

  const handleLogin = (e) => {
    e.preventDefault();
    if (!userName.trim()) {
      setLoginError("Please enter your name");
      return;
    }
    if (password !== 'Rahul123') {
      setLoginError("Incorrect password");
      return;
    }
    localStorage.setItem('syncwatch_logged_in', 'true');
    localStorage.setItem('syncwatch_username', userName);
    localStorage.setItem('syncwatch_room_id', roomId || 'global');
    setIsLoggedIn(true);
    setLoginError('');
  };

  const handleLogout = () => {
    localStorage.removeItem('syncwatch_logged_in');
    setIsLoggedIn(false);
    setMode('alone');
  };

  const toggleMode = () => {
    setMode(prev => {
      const nextMode = prev === 'alone' ? 'together' : 'alone';
      if (nextMode === 'alone') {
        stopScreenShare();
      }
      return nextMode;
    });
  };

  const startScreenShare = async () => {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      setScreenStream(stream);
      if (socket) socket.emit('start_screen_share');
      
      stream.getVideoTracks()[0].onended = () => {
         stopScreenShare();
      };
    } catch (err) {
      console.error("Screen share error", err);
    }
  };

  const stopScreenShare = () => {
    if (screenStream) {
      screenStream.getTracks().forEach(t => t.stop());
      setScreenStream(null);
    }
    Object.values(peerConnections.current).forEach(pc => pc.close());
    peerConnections.current = {};
    if (socket) socket.emit('stop_screen_share');
  };

  const handleAddSong = async (e) => {
    if (e) e.preventDefault();
    if (!searchInput) return;
    
    let videoDetails = null;
    
    // Check if the user selected a video from the dropdown
    if (selectedVideo && searchInput === selectedVideo.title) {
      videoDetails = selectedVideo;
    } else {
      // Otherwise parse input as URL
      const videoId = extractYouTubeId(searchInput) || searchInput.trim();
      if (videoId.length !== 11) {
        alert("Please select a video from search or enter a valid YouTube URL/ID");
        return;
      }
      setIsAdding(true);
      videoDetails = await fetchVideoDetails(videoId);
    }
    
    setIsAdding(false);
    setSelectedVideo(null);
    setSearchInput('');
    setSearchResults([]);
    setShowDropdown(false);

    if (mode === 'together') {
      socket.emit('add_to_bucket', videoDetails);
      socket.emit('searching', ''); // Clear other people's search bars too
    } else {
      const newBucket = [...bucket, ...(!bucket.find(v => v.id === videoDetails.id) ? [videoDetails] : [])];
      setBucket(newBucket);
      if (newBucket.length === 1 && currentSongIndex === -1) {
        setCurrentSongIndex(0);
        setIsPlaying(true);
      }
    }
  };

  const handleRemoveSong = (index) => {
    if (mode === 'together') {
      socket.emit('remove_from_bucket', index);
    } else {
      const newBucket = [...bucket];
      newBucket.splice(index, 1);
      
      if (index === currentSongIndex) {
        if (newBucket.length > 0) {
          setCurrentSongIndex(Math.min(index, newBucket.length - 1));
          setIsPlaying(true);
        } else {
          setCurrentSongIndex(-1);
          setIsPlaying(false);
        }
      } else if (index < currentSongIndex) {
        setCurrentSongIndex(currentSongIndex - 1);
      }
      setBucket(newBucket);
    }
  };

  const handlePlaySong = (index) => {
    if (mode === 'together') {
      socket.emit('play_now', index);
    } else {
      setCurrentSongIndex(index);
      setIsPlaying(true);
    }
  };

  // YouTube Player Callbacks
  const onReady = (event) => {
    playerRef.current = event.target;
    if (isPlaying) {
      event.target.playVideo();
    }
  };

  const handleStateChange = async (event) => {
    if (mode === 'alone') {
       if (event.data === YouTube.PlayerState.ENDED) {
          if (loopMode === 'one') {
             playerRef.current.internalPlayer.playVideo(); // Replay current song
          } else if (isShuffle) {
             if (bucket.length > 1) {
                let nextIndex;
                do {
                  nextIndex = Math.floor(Math.random() * bucket.length);
                } while (nextIndex === currentSongIndex);
                setCurrentSongIndex(nextIndex);
             } else {
                setCurrentSongIndex(currentSongIndex); // Replay if only one song
             }
          } else {
             const nextIndex = currentSongIndex + 1;
             if (nextIndex < bucket.length) {
                setCurrentSongIndex(nextIndex);
             } else if (loopMode === 'all') {
                setCurrentSongIndex(0);
             } else {
                setIsPlaying(false); // Stop if no loop and no next song
             }
          }
       }
       return;
    }

    if (event.data === YouTube.PlayerState.ENDED) {
       setIsPlaying(false);
       if (mode === 'together') {
          // Normal sequential play
          const nextIndex = currentSongIndex + 1;
          if (nextIndex < bucket.length) {
             handlePlaySong(nextIndex);
          } else if (loopMode === 'all') {
             handlePlaySong(0);
          }
       }
    } else if (event.data === YouTube.PlayerState.PAUSED) {
       if (mode === 'together' && socket && !isSyncing.current) {
         const t = await event.target.getCurrentTime();
         socket.emit('playback_update', { isPlaying: false, timestamp: t });
       }
    } else if (event.data === YouTube.PlayerState.PLAYING) {
       if (mode === 'together' && socket && !isSyncing.current) {
         const t = await event.target.getCurrentTime();
         socket.emit('playback_update', { isPlaying: true, timestamp: t });
       }
    }
  };

  const currentVideo = currentSongIndex >= 0 && currentSongIndex < bucket.length 
    ? bucket[currentSongIndex] 
    : null;

  if (!isLoggedIn) {
    return (
      <div className="app-container login-layout">
        <div className="login-box glass-panel">
          <h1>
            <FiMusic style={{color: '#818cf8', marginRight: '8px'}} />
            SyncWatch
          </h1>
          <p className="login-subtitle">Please sign in to join the room</p>
          
          <form onSubmit={handleLogin} className="login-form">
            <div className="form-group">
              <label>Your Name</label>
              <input 
                type="text" 
                className="search-input" 
                placeholder="Enter your name..."
                value={userName}
                onChange={(e) => setUserName(e.target.value)}
              />
            </div>
            
            <div className="form-group">
              <label>Password</label>
              <input 
                type="password" 
                className="search-input" 
                placeholder="Enter password..."
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            
            <div className="form-group">
              <label>Room ID</label>
              <input 
                type="text" 
                className="search-input" 
                placeholder="Enter Room ID (default: global)"
                value={roomId}
                onChange={(e) => setRoomId(e.target.value)}
              />
            </div>
            
            {loginError && <div className="login-error">{loginError}</div>}
            
            <button type="submit" className="login-btn">
              Join Room
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="app-container">
      <header className="header glass-panel">
        <div className="header-brand">
          <h1>
            <FiMusic style={{color: '#818cf8'}} />
            SyncWatch
          </h1>
          <button className="logout-btn" onClick={handleLogout}>Logout</button>
        </div>
        
        <div className="mode-toggle" onClick={toggleMode}>
          <div className={`mode-slider ${mode === 'together' ? 'together' : ''}`}></div>
          <span style={{zIndex: 1, color: mode === 'alone' ? 'white' : 'var(--text-muted)'}}>Alone</span>
          <span style={{zIndex: 1, color: mode === 'together' ? 'white' : 'var(--text-muted)'}}>Together</span>
        </div>
      </header>

      <main className="main-content">
        <section className="player-section">
          <div className="video-container glass-panel">
            {currentVideo ? (
              <YouTube 
                videoId={currentVideo.id}
                opts={{
                  width: '100%',
                  height: '100%',
                  playerVars: {
                    autoplay: isPlaying ? 1 : 0,
                    controls: 1,
                    rel: 0,
                    showinfo: 0,
                    modestbranding: 1
                  }
                }}
                onReady={(e) => playerRef.current = { internalPlayer: e.target }}
                onStateChange={handleStateChange}
                style={{ width: '100%', height: '100%', position: 'absolute', top: 0, left: 0 }}
              />
            ) : (
              <div className="video-placeholder">
                <FiPlay size={48} style={{marginBottom: '16px', display: 'block', margin: '0 auto', opacity: 0.5}} />
                <p>Add a song to your bucket to start listening</p>
              </div>
            )}
          </div>
        </section>

        <section className="bucket-section glass-panel">
          <div className="bucket-header">
            <h2>Your Bucket</h2>
            <div className="playback-controls">
              <button 
                className={`control-btn ${isShuffle ? 'active' : ''}`} 
                onClick={toggleShuffle} 
                title="Shuffle"
              >
                <FiShuffle />
              </button>
              <button 
                className={`control-btn ${loopMode !== 'none' ? 'active' : ''}`} 
                onClick={toggleLoopMode}
                title={`Loop: ${loopMode}`}
              >
                <FiRepeat />
                {loopMode === 'one' && <span className="loop-one-badge">1</span>}
                {loopMode === 'none' && <span className="disabled-line"></span>}
              </button>
            </div>
            <span style={{color: 'var(--text-muted)', fontSize: '14px', marginLeft: 'auto'}}>
              {bucket.length} items
            </span>
          </div>

          <div className="search-container">
            <form className="search-bar" onSubmit={handleAddSong}>
              <FiSearch size={20} color="#cbd5e1" style={{marginTop: '12px'}}/>
              <input 
                type="text" 
                className="search-input" 
                placeholder="Search or paste URL..."
                value={searchInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchInput(val);
                  if (mode === 'together' && socket) {
                    socket.emit('searching', val);
                  }
                  if (selectedVideo && val !== selectedVideo.title) {
                    setSelectedVideo(null); // Clear selection if user types something else
                  }
                }}
                onFocus={() => { if(searchResults.length > 0) setShowDropdown(true); }}
                onBlur={() => setTimeout(() => setShowDropdown(false), 200)}
              />
              <button type="submit" className="add-btn" disabled={isAdding}>
                {isAdding ? 'Adding...' : <><FiPlus /> Add</>}
              </button>
            </form>

            {showDropdown && searchResults.length > 0 && (
              <div className="search-dropdown glass-panel">
                {isSearching ? (
                  <div className="search-loading">Searching...</div>
                ) : (
                  searchResults.map(result => (
                    <div 
                      key={result.id} 
                      className="search-result-item"
                      onMouseDown={(e) => { 
                        e.preventDefault(); 
                        setSelectedVideo(result);
                        setSearchInput(result.title);
                        setShowDropdown(false);
                      }}
                    >
                      <img src={result.thumbnail} alt={result.title} />
                      <div className="result-info">
                        <div className="result-title">{result.title}</div>
                        <div className="result-author">{result.author}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="bucket-list">
            {bucket.length === 0 ? (
              <div style={{textAlign: 'center', padding: '40px 20px', color: 'var(--text-muted)'}}>
                Your bucket is empty. Add songs using the search bar.
              </div>
            ) : (
              bucket.map((song, index) => {
                const isItemPlaying = index === currentSongIndex;
                return (
                  <div 
                    key={`${song.id}-${song.addedAt}-${index}`} 
                    className={`bucket-item ${isItemPlaying ? 'active' : ''}`}
                    onClick={() => handlePlaySong(index)}
                  >
                    <img src={song.thumbnail} alt={song.title} className="song-thumb" />
                    <div className="song-info">
                      <div className="song-title">{song.title}</div>
                      <div className="song-meta">{isItemPlaying ? 'Playing now' : 'Up next'}</div>
                    </div>
                    {isItemPlaying && (
                      <div className="playing-indicator">
                        <div className="bar"></div>
                        <div className="bar"></div>
                        <div className="bar"></div>
                      </div>
                    )}
                    <button 
                      className="remove-btn" 
                      onClick={(e) => { e.stopPropagation(); handleRemoveSong(index); }}
                      title="Remove from bucket"
                    >
                      <FiTrash2 size={18} />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

export default App;
