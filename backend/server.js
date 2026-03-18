const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const ytSearch = require('yt-search');

const app = express();
app.use(cors());

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

app.get('/api/search', async (req, res) => {
  try {
    const q = req.query.q;
    if (!q) return res.json([]);
    const r = await ytSearch(q);
    const videos = r.videos.slice(0, 8).map(v => ({
      id: v.videoId,
      title: v.title,
      thumbnail: v.thumbnail,
      author: v.author.name,
      addedAt: Date.now()
    }));
    res.json(videos);
  } catch (err) {
    console.error("Search error", err);
    res.status(500).json({ error: err.message });
  }
});

// App State (Single Room 'global' for Together mode)
let bucket = [];
let currentSongIndex = -1;
let currentPlaybackState = {
  isPlaying: false,
  timestamp: 0,
  lastUpdate: Date.now()
};
let loopMode = 'all'; // 'none', 'one', 'all'
let isShuffle = false;

io.on('connection', (socket) => {
  console.log(`User connected: ${socket.id}`);

  // Send current state to newly connected client
  socket.emit('sync_state', {
    bucket,
    currentSongIndex,
    currentPlaybackState,
    loopMode,
    isShuffle
  });

  // Client actions
  socket.on('add_to_bucket', (song) => {
    bucket.push(song);
    io.emit('bucket_updated', bucket);
    
    // Auto-play if it's the first song
    if (bucket.length === 1 && currentSongIndex === -1) {
      currentSongIndex = 0;
      currentPlaybackState = { isPlaying: true, timestamp: 0, lastUpdate: Date.now() };
      io.emit('play_song', { currentSongIndex, currentPlaybackState });
    }
  });

  socket.on('remove_from_bucket', (index) => {
    if (index >= 0 && index < bucket.length) {
      bucket.splice(index, 1);
      
      // Adjust current song index
      if (index === currentSongIndex) {
        // Song removed was playing, move to next (which is now at same index) or stop
        if (bucket.length > 0) {
          if (currentSongIndex >= bucket.length) {
            currentSongIndex = bucket.length - 1;
          }
          currentPlaybackState = { isPlaying: true, timestamp: 0, lastUpdate: Date.now() };
          io.emit('play_song', { currentSongIndex, currentPlaybackState });
        } else {
          currentSongIndex = -1;
          currentPlaybackState = { isPlaying: false, timestamp: 0, lastUpdate: Date.now() };
          io.emit('stop_playback');
        }
      } else if (index < currentSongIndex) {
        currentSongIndex--;
      }
      io.emit('bucket_updated', bucket);
    }
  });

  socket.on('play_now', (index) => {
    if (index >= 0 && index < bucket.length) {
      currentSongIndex = index;
      currentPlaybackState = { isPlaying: true, timestamp: 0, lastUpdate: Date.now() };
      io.emit('play_song', { currentSongIndex, currentPlaybackState });
    }
  });

  socket.on('playback_update', (state) => {
    // Client sends their playback state (playing/paused/time)
    currentPlaybackState = {
      ...state,
      lastUpdate: Date.now()
    };
    socket.broadcast.emit('sync_playback', currentPlaybackState);
  });

  socket.on('searching', (query) => {
    socket.broadcast.emit('user_searching', query);
  });

  socket.on('set_playback_mode', (modes) => {
    if (modes.loopMode !== undefined) loopMode = modes.loopMode;
    if (modes.isShuffle !== undefined) isShuffle = modes.isShuffle;
    io.emit('playback_mode_updated', { loopMode, isShuffle });
  });

  socket.on('request_sync', (clientBucket = []) => {
     // Merge client's local bucket into the server bucket to prevent data loss
     if (Array.isArray(clientBucket)) {
       let changed = false;
       clientBucket.forEach(song => {
         if (!bucket.find(s => s.id === song.id)) {
           bucket.push(song);
           changed = true;
         }
       });
       if (changed) {
         io.emit('bucket_updated', bucket);
       }
     }

     socket.emit('sync_state', {
        bucket,
        currentSongIndex,
        currentPlaybackState,
        loopMode,
        isShuffle
     });
  });

  socket.on('disconnect', () => {
    console.log(`User disconnected: ${socket.id}`);
  });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`Socket.IO Server running on port ${PORT}`);
});
