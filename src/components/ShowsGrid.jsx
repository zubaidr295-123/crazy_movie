import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Container, Row, Col, Card, Button, Spinner, Alert, Modal } from 'react-bootstrap';
import {
  fetchMoviesFromDrive,
  isDownloaded as checkIsDownloaded,
  markAsDownloaded,
  saveDownloadSession,
  consumeDownloadSession
} from '../services/googleDrive';
import './ShowsGrid.css';
import AdGateModal from './AdGateModal';
import AdBanner from './AdBanner';
import AdZone from './AdZone';
import Hls from 'hls.js';

// Convert MB string to GB when >= 1000 MB
const formatSize = (sizeStr) => {
  if (!sizeStr) return sizeStr;
  const match = sizeStr.match(/([\d.]+)\s*MB/i);
  if (match) {
    const mb = parseFloat(match[1]);
    if (mb >= 1000) {
      return (mb / 1024).toFixed(2) + ' GB';
    }
    return mb.toFixed(0) + ' MB';
  }
  return sizeStr;
};

const getFullscreenElement = () => (
  document.fullscreenElement || document.webkitFullscreenElement || null
);

const exitFullscreen = () => {
  const exit = document.exitFullscreen || document.webkitExitFullscreen;
  if (!exit) return;

  const result = exit.call(document);
  if (result?.catch) result.catch(() => { });
};

const formatPlaybackTime = (seconds) => {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';

  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  return `${minutes}:${String(secs).padStart(2, '0')}`;
};

const ShowsGrid = () => {
  const [searchQuery, setSearchQuery] = useState('');
  const [movies, setMovies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [downloadingId, setDownloadingId] = useState(null);
  const [selectedMovie, setSelectedMovie] = useState(null);
  const [showPlayer, setShowPlayer] = useState(false);
  const [showAdGate, setShowAdGate] = useState(false);
  const [pendingDownloadMovie, setPendingDownloadMovie] = useState(null);
  const [midStreamAdShown, setMidStreamAdShown] = useState(false);
  const [qualityMode, setQualityMode] = useState('720p');
  const [currentActiveQuality, setCurrentActiveQuality] = useState('720p');
  const [showQualityMenu, setShowQualityMenu] = useState(false);

  const [downloadFeedback, setDownloadFeedback] = useState(null);
  const [selectedLang, setSelectedLang] = useState('hi');
  const [pendingTime, setPendingTime] = useState(0);
  const [seekStartTime, setSeekStartTime] = useState(0);
  const [audioError, setAudioError] = useState(null);
  const [isDualAudio, setIsDualAudio] = useState(false);
  const [showAudioMenu, setShowAudioMenu] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showSpeedSubmenu, setShowSpeedSubmenu] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [streamOffset, setStreamOffset] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const [isSeeking, setIsSeeking] = useState(false);
  const [seekValue, setSeekValue] = useState(0);
  const [isBuffering, setIsBuffering] = useState(true);
  const [mediaDuration, setMediaDuration] = useState(null);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const controlsTimeoutRef = useRef(null);
  const videoRef = useRef(null);
  const wrapperRef = useRef(null);
  const audioMenuRef = useRef(null);
  const bufferingStartRef = useRef(null);
  const bufferingCheckIntervalRef = useRef(null);
  const hlsRef = useRef(null);
  const lastTapRef = useRef({ time: 0, side: null, count: 0 });
  const seekAccumulatorRef = useRef({ delta: 0, timeout: null });
  const seekIndicatorTimeoutRef = useRef(null);
  const [seekIndicator, setSeekIndicator] = useState({ show: false, side: '', text: '', key: 0 });

  const isHls = selectedMovie?.streamUrl?.includes('.m3u8');

  const requestWrapperFullscreen = () => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;

    const requestFullscreen = wrapper.requestFullscreen || wrapper.webkitRequestFullscreen;
    if (!requestFullscreen) return;

    const result = requestFullscreen.call(wrapper);
    if (result?.catch) result.catch(() => { });
  };

  const toggleFullscreen = (event) => {
    event.preventDefault();
    event.stopPropagation();

    if (getFullscreenElement()) {
      exitFullscreen();
      return;
    }

    requestWrapperFullscreen();
  };

  const handleLanguageChange = (lang) => {
    if (selectedLang === lang) return;
    setAudioError(null);
    setSelectedLang(lang);

    if (isHls && hlsRef.current) {
      // HLS Native Audio Switch
      const tracks = hlsRef.current.audioTracks;
      const targetIndex = tracks.findIndex(t => (t.name || '').toLowerCase().includes(lang === 'hi' ? 'hin' : 'eng'));
      if (targetIndex !== -1) {
        hlsRef.current.audioTrack = targetIndex;
      }
    } else {
      if (videoRef.current) {
        const newOffset = streamOffset + videoRef.current.currentTime;
        setStreamOffset(newOffset);
        setSeekStartTime(newOffset);
        setCurrentTime(0);
      }
    }
  };

  const togglePlay = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!videoRef.current) return;
    if (videoRef.current.paused) {
      videoRef.current.play();
    } else {
      videoRef.current.pause();
    }
  };

  const handleSeekChange = (e) => {
    setIsSeeking(true);
    setSeekValue(parseFloat(e.target.value));
  };

  const handleSeekCommit = (e) => {
    setIsSeeking(false);
    const newTime = parseFloat(e.target.value);

    if (isHls && videoRef.current) {
      // HLS: just set currentTime directly — instant seek
      videoRef.current.currentTime = newTime;
      // Preserve playback speed after seeking
      videoRef.current.playbackRate = playbackRate;
      setStreamOffset(0);
      setCurrentTime(newTime);
    } else {
      // Non-HLS: reload the stream URL from the new timestamp
      setSeekStartTime(newTime);
      setStreamOffset(newTime);
      setCurrentTime(0);
    }
  };

  const toggleMute = (event) => {
    event.preventDefault();
    event.stopPropagation();

    if (!videoRef.current) {
      setIsMuted(prev => !prev);
      return;
    }

    const nextMuted = !videoRef.current.muted;
    videoRef.current.muted = nextMuted;
    setIsMuted(nextMuted);
  };

  const setVideoPlaybackRate = (rate) => {
    if (videoRef.current) {
      videoRef.current.playbackRate = rate;
    }
    setPlaybackRate(rate);
  };

  const togglePictureInPicture = async (event) => {
    event.preventDefault();
    event.stopPropagation();

    const video = videoRef.current;
    if (!video || !document.pictureInPictureEnabled) return;

    try {
      if (document.pictureInPictureElement === video) {
        await document.exitPictureInPicture();
      } else {
        await video.requestPictureInPicture();
      }
    } catch (err) {
      console.error('Picture-in-picture failed', err);
    }
  };

  const showSeekIndicator = useCallback((delta, displayAmount) => {
    const amount = displayAmount !== undefined ? displayAmount : Math.abs(delta);
    const side = delta > 0 ? 'right' : 'left';
    setSeekIndicator(prev => ({
      show: true,
      side,
      amount,
      text: `${amount}`,
      key: prev.key + 1
    }));
    if (seekIndicatorTimeoutRef.current) {
      clearTimeout(seekIndicatorTimeoutRef.current);
    }
    seekIndicatorTimeoutRef.current = setTimeout(() => {
      setSeekIndicator(prev => ({ ...prev, show: false }));
    }, 600);
  }, []);

  const performSeek = useCallback((delta, displayAmount) => {
    if (!videoRef.current) return;
    showSeekIndicator(delta, displayAmount);

    if (isHls) {
      const video = videoRef.current;
      let newTime = video.currentTime + delta;
      newTime = Math.max(0, Math.min(newTime, mediaDuration || video.duration || newTime));
      video.currentTime = newTime;
      video.playbackRate = playbackRate;
      setStreamOffset(0);
      setCurrentTime(newTime);
    } else {
      seekAccumulatorRef.current.delta += delta;
      if (seekAccumulatorRef.current.timeout) {
        clearTimeout(seekAccumulatorRef.current.timeout);
      }
      seekAccumulatorRef.current.timeout = setTimeout(() => {
        if (!videoRef.current) return;
        const video = videoRef.current;
        let newTime = streamOffset + video.currentTime + seekAccumulatorRef.current.delta;
        newTime = Math.max(0, Math.min(newTime, mediaDuration || video.duration || newTime));
        setSeekStartTime(newTime);
        setStreamOffset(newTime);
        setCurrentTime(0);
        seekAccumulatorRef.current.delta = 0;
        seekAccumulatorRef.current.timeout = null;
      }, 250);
    }
  }, [isHls, playbackRate, streamOffset, mediaDuration, showSeekIndicator]);

  const triggerSeek = useCallback((side) => {
    const now = Date.now();

    if (now - lastTapRef.current.time < 500 && lastTapRef.current.side === side) {
      lastTapRef.current.count += 1;
    } else {
      lastTapRef.current.count = 1;
    }

    lastTapRef.current.time = now;
    lastTapRef.current.side = side;

    const seekAmount = 10;
    const displayAmount = lastTapRef.current.count * 10;

    performSeek(side === 'right' ? seekAmount : -seekAmount, displayAmount);
  }, [performSeek]);

  const handleVideoInteraction = useCallback((e) => {
    if (e.target.closest('.player-overlay-controls') || e.target.closest('.audio-track-menu') || e.target.closest('.more-options-menu') || e.target.closest('.video-buffering-overlay')) return;

    const rect = e.currentTarget.getBoundingClientRect();
    let clientX = e.clientX;
    if (clientX === undefined && e.changedTouches && e.changedTouches.length > 0) {
      clientX = e.changedTouches[0].clientX;
    }
    if (clientX === undefined) return;

    const relativeX = (clientX - rect.left) / rect.width;

    if (relativeX > 0.3 && relativeX < 0.7) {
      if (videoRef.current) {
        if (videoRef.current.paused) {
          videoRef.current.play().catch(() => { });
        } else {
          videoRef.current.pause();
        }
      }
      return;
    }

    const side = relativeX >= 0.7 ? 'right' : 'left';
    triggerSeek(side);
  }, [triggerSeek]);

  useEffect(() => {
    if (!showPlayer) return;
    const handleKeyDown = (e) => {
      const tag = e.target.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        triggerSeek('right');
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        triggerSeek('left');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showPlayer, triggerSeek]);

  // Close overlay menus when clicking outside
  useEffect(() => {
    if (!showAudioMenu && !showMoreMenu && !showQualityMenu) return;
    const handleClickOutside = (e) => {
      if (audioMenuRef.current && !audioMenuRef.current.contains(e.target)) {
        setShowAudioMenu(false);
        setShowMoreMenu(false);
        setShowQualityMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showAudioMenu, showMoreMenu, showQualityMenu]);

  // Fullscreen: make the wrapper div the fullscreen element so our audio button
  // (which is an HTML child of the wrapper) is always visible on top of the video.
  useEffect(() => {
    let docMouseHandler = null;

    const handleFullscreenChange = () => {
      const fsEl = getFullscreenElement();

      if (fsEl === videoRef.current && wrapperRef.current) {
        // If a browser still lets the native video fullscreen button through,
        // immediately leave it. The audio button is a sibling, so fullscreen
        // must be owned by the wrapper for the overlay to remain visible.
        setIsFullscreen(true);
        setControlsVisible(true);
        exitFullscreen();
        return;
      }

      const entering = !!fsEl;
      setIsFullscreen(entering);
      setControlsVisible(true);
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);

      if (entering) {
        // In fullscreen, native controls bar is shadow DOM — mousemove events
        // from it don't bubble to React. Add a raw document listener so we
        // can show our overlay whenever the user moves the mouse anywhere.
        docMouseHandler = () => {
          setControlsVisible(true);
          if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
          controlsTimeoutRef.current = setTimeout(() => {
            if (videoRef.current && !videoRef.current.paused) {
              setControlsVisible(true);
            }
          }, 3000);
        };
        document.addEventListener('mousemove', docMouseHandler);
      } else {
        // Exited fullscreen — remove the document mousemove listener
        if (docMouseHandler) {
          document.removeEventListener('mousemove', docMouseHandler);
          docMouseHandler = null;
        }
      }
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      if (docMouseHandler) document.removeEventListener('mousemove', docMouseHandler);
    };
  }, []);

  // HLS Initialization
  useEffect(() => {
    if (!videoRef.current || !selectedMovie || !showPlayer) return;

    if (isHls && Hls.isSupported()) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
      }

      const hls = new Hls({ autoStartLoad: true });
      hlsRef.current = hls;

      hls.loadSource(selectedMovie.streamUrl);
      hls.attachMedia(videoRef.current);

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setIsDualAudio(hls.audioTracks.length > 1);
        if (seekStartTime > 0) {
          videoRef.current.currentTime = seekStartTime;
        }
        videoRef.current.play().catch(() => { });
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (event, data) => {
        const level = hls.levels[data.level];
        if (level && level.height) {
          setCurrentActiveQuality(`${level.height}p`);
        }
      });

      hls.on(Hls.Events.ERROR, (event, data) => {
        if (data.fatal) {
          switch (data.type) {
            case Hls.ErrorTypes.NETWORK_ERROR:
              hls.startLoad();
              break;
            case Hls.ErrorTypes.MEDIA_ERROR:
              hls.recoverMediaError();
              break;
            default:
              hls.destroy();
              break;
          }
        }
      });
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [selectedMovie, showPlayer, isHls, seekStartTime]);

  // Preserve playback rate across video source changes (e.g., after seeking)
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, selectedMovie, seekStartTime, isHls]);

  // Show/hide overlay in windowed (non-fullscreen) mode
  const showControls = () => {
    setControlsVisible(true);
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    controlsTimeoutRef.current = setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) {
        setControlsVisible(false);
      }
    }, 3000);
  };

  const handleVideoMouseMove = showControls;

  const handleVideoMouseLeave = () => {
    if (videoRef.current && !videoRef.current.paused) {
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
      setControlsVisible(false);
    }
  };

  useEffect(() => {
    const loadMovies = async () => {
      try {
        setLoading(true);
        const { movies: data, isDemo } = await fetchMoviesFromDrive();
        setMovies(data);
        if (isDemo) {
          setError("Demo Mode: Configure your Google Drive API Key in .env to access your own vault.");
        } else {
          setError(null);
        }
        setLoading(false);
      } catch (err) {
        setError("Failed to connect to the backend. Please ensure the dev server is running.");
        setLoading(false);
      }
    };
    loadMovies();
  }, []);

  const startBufferingTimer = () => {
    setIsBuffering(true);
    if (!bufferingStartRef.current) {
      bufferingStartRef.current = Date.now();
    }
    // Only auto-downgrade for non-HLS streams; HLS handles ABR natively
    if (!bufferingCheckIntervalRef.current && qualityMode === 'auto' && !isHls) {
      bufferingCheckIntervalRef.current = setInterval(() => {
        if (!bufferingStartRef.current) return;
        const elapsed = Date.now() - bufferingStartRef.current;
        if (elapsed > 4000) { // 4 seconds of continuous buffering
          setCurrentActiveQuality(prev => {
            if (prev !== '240p' && videoRef.current) {
              console.log(`[Auto Quality] Very slow network detected. Downgrading directly to 240p...`);
              const currTime = videoRef.current.currentTime;
              setStreamOffset(streamOffset + currTime);
              setSeekStartTime(streamOffset + currTime);
              setCurrentTime(0);
            }
            return '240p';
          });
          // Reset timer so it doesn't instantly trigger again
          bufferingStartRef.current = Date.now() + 2000;
        }
      }, 1000);
    }
  };

  const clearBufferingTimer = () => {
    setIsBuffering(false);
    bufferingStartRef.current = null;
    if (bufferingCheckIntervalRef.current) {
      clearInterval(bufferingCheckIntervalRef.current);
      bufferingCheckIntervalRef.current = null;
    }
  };

  const handleQualityChange = (q) => {
    if (qualityMode === q) return;
    setQualityMode(q);
    if (q !== 'auto') {
      setCurrentActiveQuality(q);
    }

    if (isHls && hlsRef.current) {
      // HLS: use native level switching (instant, no reload)
      if (q === 'auto') {
        hlsRef.current.currentLevel = -1; // auto
      } else {
        const height = parseInt(q.replace('p', ''), 10);
        const levels = hlsRef.current.levels;
        const targetIndex = levels.findIndex(l => l.height === height);
        if (targetIndex !== -1) {
          hlsRef.current.currentLevel = targetIndex;
        }
      }
    } else {
      // Non-HLS: reload stream from current position
      if (videoRef.current) {
        const newOffset = streamOffset + videoRef.current.currentTime;
        setStreamOffset(newOffset);
        setSeekStartTime(newOffset);
        setCurrentTime(0);
      }
    }
    setShowQualityMenu(false);
    setShowMoreMenu(false);
  };

  const handleWatch = async (movie) => {
    try {
      // window.open('https://fluffy-machine.com/b/3aV.0dPJ3kpwvQbEmhVeJ/ZnDe0/3-M/DZYnxHNdTvkm3hLsTNcKw/NdjNE/2MMIDdEk', '_blank');
    } catch (e) {
      console.error('Popunder failed', e);
    }
    setMidStreamAdShown(false);
    setSelectedMovie(movie);
    setSelectedLang('hi'); // Default to Hindi
    setQualityMode('720p');
    setCurrentActiveQuality('720p');
    setShowQualityMenu(false);
    clearBufferingTimer();
    setPendingTime(0);
    setSeekStartTime(0);
    setStreamOffset(0);
    setCurrentTime(0);
    setAudioError(null);
    setIsDualAudio(false); // Reset until probe finishes
    startBufferingTimer(); // Show spinner while video loads
    setShowPlayer(true);

    // Probe the movie's audio tracks to determine if dual audio is available
    try {
      const res = await fetch(`/api/probe?id=${encodeURIComponent(movie.id)}`);
      if (res.ok) {
        const data = await res.json();
        console.log('[PROBE RESULT]', movie.title, data);
        setIsDualAudio(data.isDualAudio || false);
        if (data.duration) setMediaDuration(data.duration);
        // If the movie has no Hindi but has English, default to English
        if (!data.hasHindi && data.hasEnglish) setSelectedLang('en');
      }
    } catch (e) {
      console.warn('[PROBE] Failed for', movie.title, e);
    }
  };

  const handleDownload = async (movie) => {
    try {
      window.open('https://fluffy-machine.com/bc3fVm0.Pu3Hp/vbb/maVMJBZxD/0V3uMbDMYsxNNBj/I/xVLITlcMwNNHjlE/2YMgjAU-', '_blank');
    } catch (e) {
      console.error('Popunder failed', e);
    }
    setDownloadFeedback(null);
    setPendingDownloadMovie(movie);
    setShowAdGate(true);
  };

  const completeAdAndDownload = useCallback(async () => {
    const movie = pendingDownloadMovie;
    if (!movie?.id) return;

    setDownloadingId(movie.id);

    try {
      const gateRes = await fetch(`/api/gate?id=${encodeURIComponent(movie.id)}`);
      if (!gateRes.ok) {
        const text = await gateRes.text();
        throw new Error(text || 'Failed to unlock download');
      }
      const { token, nonce } = await gateRes.json();
      if (!token) throw new Error('Missing download token');

      const downloadUrl = `/api/download?id=${encodeURIComponent(movie.id)}&token=${encodeURIComponent(token)}`;
      saveDownloadSession(movie.id, token, nonce);
      window.open(downloadUrl, '_blank');
      consumeDownloadSession(movie.id);
      markAsDownloaded(movie.id);
      setMovies((prev) => [...prev]);

      setDownloadFeedback({
        type: 'success',
        message: `"${movie.title}" download started!`
      });

    } catch (err) {
      console.error('Download failed', err);
      setDownloadFeedback({
        type: 'error',
        message: 'Download failed. Please try again.'
      });
    } finally {
      setDownloadingId(null);
      setPendingDownloadMovie(null);
    }
  }, [pendingDownloadMovie]);

  useEffect(() => {
    if (!downloadFeedback) return;
    const t = setTimeout(() => setDownloadFeedback(null), 8000);
    return () => clearTimeout(t);
  }, [downloadFeedback]);

  const filteredMovies = movies.filter(movie =>
    movie.title.toLowerCase().includes(searchQuery.toLowerCase())
  );

  if (loading) return (
    <div className="text-center py-5">
      <Spinner animation="border" variant="danger" />
      <p className="mt-3 text-muted">Scanning Wasabi Cloud Vault...</p>
    </div>
  );

  return (
    <section className="shows-grid-section py-5" id="movies-section">
      <Container className="px-4">
        <div className="text-center mb-5 reveal visible">
          <div className="section-divider"></div>
          <h6 className="text-primary-red text-uppercase fw-bold mb-2" style={{ letterSpacing: '3px' }}>Secure Media Library</h6>
          <h2 className="fw-bold display-5 mb-3 text-glow">Wasabi Cloud Vault</h2>
          <div className="movie-count-pill mb-4">
            <i className="bi bi-collection-play"></i>
            <span>Library Status: <span className="count">{movies.length} Movies</span> Ready</span>
          </div>

          <div className="mx-auto mt-2 mb-5">
            <div className="search-input-group d-flex align-items-center mx-auto" style={{ maxWidth: '550px' }}>
              <i className="bi bi-search text-muted me-3"></i>
              <input
                type="text"
                className="form-control bg-transparent border-0 shadow-none"
                placeholder="Find a movie in your collection..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button
                  className="btn btn-sm text-muted border-0 p-0"
                  onClick={() => setSearchQuery('')}
                >
                  <i className="bi bi-x-circle-fill"></i>
                </button>
              )}
            </div>
          </div>

          <AdBanner />
          {/* <AdZone src="//shameful-farm.com/bPX.VTssd/GClt0gY_W/cM/ae-mV9juOZJUvlkk/PyTPciwRNgjqEV2yMjjLkWtANCzTAF2wMQTcY-zgMcwI" minHeight="250px" /> */}
        </div>

        {error && <Alert variant="danger" className="text-danger border-danger glass-card mb-5">{error}</Alert>}

        {downloadFeedback && (
          <Alert
            variant={downloadFeedback.type === 'success' ? 'success' : 'danger'}
            className={`download-feedback-alert glass-card mb-5 ${downloadFeedback.type === 'success' ? 'text-success border-success' : 'text-danger border-danger'}`}
            dismissible
            onClose={() => setDownloadFeedback(null)}
          >
            <i className={`bi ${downloadFeedback.type === 'success' ? 'bi-check-circle-fill' : 'bi-exclamation-triangle-fill'} me-2`}></i>
            {downloadFeedback.message}
          </Alert>
        )}

        <Row xs={2} sm={3} md={4} lg={5} className="g-3 g-md-4">
          {filteredMovies.flatMap((movie, index) => {
            const hasDownloaded = checkIsDownloaded(movie.id);
            const card = (
              <Col key={movie.id} className="reveal visible">
                <Card className="grid-show-card glass-card border-0 h-100 shadow-lg overflow-hidden">
                  <div className="grid-img-container position-relative overflow-hidden" style={{ height: '380px' }}>
                    <Card.Img src={movie.image} className="img-fluid h-100 object-fit-cover" />

                    <div className="position-absolute top-0 start-0 p-3 d-flex flex-column gap-2">
                      <span className="premium-badge badge-hd shadow-sm">HD 1080p</span>
                      <span className="premium-badge badge-fast shadow-sm">Ultra Fast</span>
                    </div>

                    <div className="grid-overlay d-flex flex-column gap-2 p-3 justify-content-end">
                      <Button
                        variant="primary"
                        className="btn-primary-blue w-100 py-2 fw-bold mb-1 grid-action-btn"
                        onClick={() => handleWatch(movie)}
                      >
                        <i className="bi bi-play-fill me-1"></i> WATCH ONLINE
                      </Button>
                      <Button
                        variant="danger"
                        className="btn-primary-red w-100 py-2 fw-bold grid-action-btn"
                        onClick={() => handleDownload(movie)}
                        disabled={downloadingId === movie.id}
                      >
                        {downloadingId === movie.id
                          ? <><Spinner animation="border" size="sm" className="me-1" /> PROCESSING...</>
                          : hasDownloaded
                            ? <><i className="bi bi-arrow-repeat me-1"></i> DOWNLOAD AGAIN</>
                            : <><i className="bi bi-download me-1"></i> DOWNLOAD NOW</>
                        }
                      </Button>
                      {movie.size && <span className="small text-white opacity-75 text-center mt-1 fw-bold text-uppercase" style={{ letterSpacing: '1px', fontSize: '0.7rem' }}>{formatSize(movie.size)}</span>}
                    </div>
                    {hasDownloaded && (
                      <div className="downloaded-badge" style={{ background: 'var(--primary)' }}>
                        <i className="bi bi-check-circle-fill me-1"></i> SAVED
                      </div>
                    )}
                  </div>
                  <Card.Body className="px-3 pt-3 pb-4">
                    <Card.Title className="fs-6 fw-bold mb-2 text-truncate" style={{ color: 'var(--text-primary)' }}>
                      {movie.title}
                    </Card.Title>
                    <div className="d-flex justify-content-between align-items-center small mt-1">
                      <span className="text-uppercase tracking-wider fw-bold" style={{ color: 'var(--primary)', fontSize: '0.7rem' }}>
                        {movie.category}
                      </span>
                      <span className="fw-bold px-2 py-1 rounded shadow-sm" style={{ backgroundColor: 'var(--primary)', color: 'white', fontSize: '0.75rem', border: '1px solid rgba(255,255,255,0.1)' }}>
                        2026
                      </span>
                    </div>
                  </Card.Body>
                </Card>
              </Col>
            );

            // Inject Mid-Grid Ad Banner (Zone 7) after the 8th movie card (index === 7)
            if (index === 7) {
              const adCard = (
                <Col key="mid-grid-ad" className="reveal visible d-flex align-items-center justify-content-center">
                  <Card className="grid-show-card glass-card border-0 h-100 shadow-lg overflow-hidden w-100 justify-content-center p-3 text-center" style={{ minHeight: '380px' }}>
                    {/* <AdZone src="//shameful-farm.com/bVXZV/s.dTGol_0/YiWfcn/ReUmW9huuZaUIlVktPdTdc/wqNwj/Eq2SN/DMU/tONBz/A/2wM/TmYc0mOHQW" minHeight="250px" /> */}
                  </Card>
                </Col>
              );
              return [card, adCard];
            }

            return card;
          })}
        </Row>

        {filteredMovies.length === 0 && !loading && (
          <div className="text-center py-5 glass-card my-5 rounded-4 border-dashed">
            <i className="bi bi-search display-1 text-muted opacity-25 mb-4 d-block"></i>
            <h4 className="fw-bold text-secondary">No movies found</h4>
            <p className="text-muted mb-4 px-3">We couldn't find any results for "{searchQuery}". Check the spelling or try again.</p>
            <Button variant="danger" className="btn-primary-red px-4" onClick={() => setSearchQuery('')}>
              Reset Library Search
            </Button>
          </div>
        )}

        <Modal
          show={showPlayer}
          onHide={() => setShowPlayer(false)}
          size="xl"
          centered
          className="movie-player-modal"
          contentClassName="bg-dark border-0 overflow-hidden"
        >
          <Modal.Header className="border-0 pb-3 bg-dark d-flex justify-content-between align-items-start">
            <div>
              <Modal.Title className="text-white fs-5 fw-bold mb-2">
                <i className="bi bi-film me-2 text-primary"></i>
                {selectedMovie?.title ? selectedMovie.title.replace(/\bhindi\b/gi, selectedLang === 'en' ? 'English' : 'Hindi') : ''}
              </Modal.Title>
            </div>
            <button type="button" className="btn-close btn-close-white mt-1" aria-label="Close" onClick={() => setShowPlayer(false)}></button>
          </Modal.Header>
          <Modal.Body className="p-0 bg-dark">
            {selectedMovie && (
              <div
                ref={wrapperRef}
                className="video-wrapper position-relative"
                onMouseMove={handleVideoMouseMove}
                onMouseLeave={handleVideoMouseLeave}
                onClick={handleVideoInteraction}
              >
                <video
                  ref={videoRef}
                  key={isHls ? `${selectedMovie.id}-hls` : `${selectedMovie.id}-${selectedLang}`}
                  autoPlay
                  muted={isMuted}
                  controlsList="nodownload nofullscreen noremoteplayback noplaybackrate"
                  disablePictureInPicture
                  src={!isHls ? `${selectedMovie.streamUrl}${selectedMovie.streamUrl.includes('?') ? '&' : '?'}lang=${selectedLang}&quality=${qualityMode === 'auto' ? currentActiveQuality : qualityMode}${seekStartTime > 0 ? `&start=${seekStartTime}` : ''}` : undefined}
                  onPlay={() => { setIsPlaying(true); clearBufferingTimer(); handleVideoMouseMove(); }}
                  onPause={() => {
                    setIsPlaying(false);
                    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
                  }}
                  onWaiting={startBufferingTimer}
                  onPlaying={clearBufferingTimer}
                  onCanPlay={clearBufferingTimer}
                  onLoadStart={startBufferingTimer}
                  onVolumeChange={(e) => setIsMuted(e.target.muted)}
                  onRateChange={(e) => setPlaybackRate(e.target.playbackRate)}
                  onLoadedMetadata={(e) => {
                    const video = e.target;
                    video.playbackRate = playbackRate;
                    if (isHls) {
                      // HLS always reports the full duration
                      if (video.duration) setMediaDuration(video.duration);
                    } else {
                      // Only set mediaDuration from the first load (full stream),
                      // because after seeking the reported duration is shorter.
                      if (video.duration && !mediaDuration) {
                        setMediaDuration(video.duration);
                      }
                    }
                    if (pendingTime > 0) {
                      video.currentTime = pendingTime;
                      setPendingTime(0);
                    }
                    video.play().catch(() => { });
                  }}
                  onTimeUpdate={(e) => {
                    const videoTime = e.target.currentTime;
                    setCurrentTime(isHls ? videoTime : videoTime);
                    const absoluteTime = isHls ? videoTime : (streamOffset + videoTime);
                    if (!midStreamAdShown && absoluteTime >= 1800) {
                      setMidStreamAdShown(true);
                      try {
                        window.open('https://fluffy-management.com/dOmvFWz.d-GGNKvJZdGGUh/gevmv9buJZDUTlPkHPsThcmwPNujcQ-5ENgTpMftBN/zLA/2hNaDbkE1-N/wZ', '_blank');
                      } catch (err) {
                        console.error('Mid-stream popunder failed', err);
                      }
                    }
                  }}
                >
                  Your browser does not support the video tag.
                </video>

                {/* Buffering / Loading Spinner Overlay */}
                {isBuffering && (
                  <div className="video-buffering-overlay">
                    <div className="video-buffering-spinner">
                      <svg viewBox="0 0 50 50">
                        <circle cx="25" cy="25" r="20" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
                      </svg>
                    </div>
                  </div>
                )}

                {/* Seek Indicator Overlay */}
                <div className={`seek-indicator-overlay ${seekIndicator.side} ${seekIndicator.show ? 'show' : ''}`}>
                  <div
                    className={`seek-indicator-content anim-${seekIndicator.key % 2}`}
                    data-digits={String(seekIndicator.amount || 5).length}
                  >
                    <i className={seekIndicator.side === 'left' ? 'bi bi-arrow-counterclockwise' : 'bi bi-arrow-clockwise'}></i>
                    <span>{seekIndicator.text}</span>
                  </div>
                </div>

                {/* Custom Player Controls */}
                <div
                  ref={audioMenuRef}
                  className={`player-overlay-controls${isFullscreen ? ' fullscreen-mode' : ''}`}
                  style={{ display: controlsVisible ? 'flex' : 'none', flexDirection: 'column', padding: '10px 0' }}
                >
                  <div className="player-progress-container w-100" style={{ padding: '0 10px', marginBottom: '10px' }}>
                    <input
                      type="range"
                      min="0"
                      max={mediaDuration || 0}
                      value={isSeeking ? seekValue : (isHls ? currentTime : (streamOffset + currentTime))}
                      onChange={handleSeekChange}
                      onMouseUp={handleSeekCommit}
                      onTouchEnd={handleSeekCommit}
                      style={{ width: '100%', cursor: 'pointer', height: '6px', accentColor: '#e50914' }}
                    />
                  </div>

                  <div className="w-100" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div className="player-control-left" style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <div className="player-control-item">
                        <button
                          type="button"
                          className="audio-track-btn"
                          onClick={togglePlay}
                          title={isPlaying ? 'Pause' : 'Play'}
                          aria-label={isPlaying ? 'Pause' : 'Play'}
                        >
                          <svg viewBox="0 0 36 36" aria-hidden="true" style={{ width: isFullscreen ? '30px' : '24px', height: isFullscreen ? '30px' : '24px', display: 'block' }}>
                            {isPlaying ? (
                              <path fill="currentColor" d="M12 24h4V12h-4v12zm8-12v12h4V12h-4z" />
                            ) : (
                              <path fill="currentColor" d="M14 12v12l10-6-10-6z" />
                            )}
                          </svg>
                        </button>
                      </div>

                      {mediaDuration ? (
                        <div className="custom-duration-display" style={{ color: 'white', fontWeight: 'bold', textShadow: '0 2px 4px rgba(0,0,0,0.8)', fontSize: isFullscreen ? '1.1rem' : '0.9rem', pointerEvents: 'auto', background: 'rgba(0,0,0,0.4)', padding: '6px 12px', borderRadius: '6px' }}>
                          {formatPlaybackTime(isHls ? currentTime : (streamOffset + currentTime))} / {formatPlaybackTime(mediaDuration)}
                        </div>
                      ) : null}
                    </div>

                    <div className="player-control-right" style={{ display: 'flex', gap: isFullscreen ? '10px' : '8px' }}>
                      <div className="player-control-item">
                        <button
                          type="button"
                          className="audio-track-btn"
                          onClick={() => {
                            setShowAudioMenu(prev => !prev);
                            setShowMoreMenu(false);
                          }}
                          title="Audio language"
                          aria-label="Audio language"
                          aria-expanded={showAudioMenu}
                        >
                          <svg
                            viewBox="0 0 36 36"
                            aria-hidden="true"
                            style={{ width: isFullscreen ? '30px' : '24px', height: isFullscreen ? '30px' : '24px', display: 'block' }}
                          >
                            <rect x="4" y="6" width="28" height="19" rx="3" ry="3" fill="#ffffff" />
                            <polygon points="10,25 16,25 10,32" fill="#ffffff" />
                            <rect x="8" y="11" width="20" height="2.5" rx="1.2" fill="#000000" />
                            <rect x="8" y="16" width="14" height="2.5" rx="1.2" fill="#000000" />
                          </svg>
                        </button>
                        {showAudioMenu && (
                          <div className="audio-track-menu">
                            <div className="audio-track-menu-title">Audio</div>
                            {isDualAudio ? (
                              <>
                                <button
                                  className={`audio-track-option${selectedLang === 'hi' ? ' active' : ''}`}
                                  onClick={() => { handleLanguageChange('hi'); setShowAudioMenu(false); }}
                                >Hindi</button>
                                <button
                                  className={`audio-track-option${selectedLang === 'en' ? ' active' : ''}`}
                                  onClick={() => { handleLanguageChange('en'); setShowAudioMenu(false); }}
                                >English</button>
                              </>
                            ) : (
                              <button className="audio-track-option active" disabled>
                                {selectedLang === 'hi' ? 'Hindi' : 'English'}
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="player-control-item">
                        <button
                          type="button"
                          className="sound-toggle-btn"
                          onClick={toggleMute}
                          title={isMuted ? 'Unmute' : 'Mute'}
                          aria-label={isMuted ? 'Unmute' : 'Mute'}
                        >
                          <svg
                            viewBox="0 0 36 36"
                            aria-hidden="true"
                            style={{ width: isFullscreen ? '30px' : '24px', height: isFullscreen ? '30px' : '24px', display: 'block' }}
                          >
                            <path
                              fill="currentColor"
                              d="M5 14h7l8-7v22l-8-7H5v-8z"
                            />
                            {isMuted ? (
                              <>
                                <path
                                  fill="currentColor"
                                  d="M25.4 13.2l2.1-2.1 7.4 7.4-2.1 2.1-7.4-7.4z"
                                />
                                <path
                                  fill="currentColor"
                                  d="M32.8 11.1l2.1 2.1-7.4 7.4-2.1-2.1 7.4-7.4z"
                                />
                              </>
                            ) : (
                              <>
                                <path
                                  fill="currentColor"
                                  d="M24 12.5v3c1.1.7 1.8 1.6 1.8 2.5s-.7 1.8-1.8 2.5v3c2.8-1.1 4.8-3.2 4.8-5.5s-2-4.4-4.8-5.5z"
                                />
                                <path
                                  fill="currentColor"
                                  d="M24 6.8v3.1c4.4 1.6 7.2 4.6 7.2 8.1S28.4 24.5 24 26.1v3.1c6.1-1.9 10.2-6.1 10.2-11.2S30.1 8.7 24 6.8z"
                                />
                              </>
                            )}
                          </svg>
                        </button>
                      </div>

                      <div className="player-control-item">
                        <button
                          type="button"
                          className="fullscreen-toggle-btn"
                          onClick={toggleFullscreen}
                          title={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                        >
                          <svg
                            viewBox="0 0 36 36"
                            aria-hidden="true"
                            style={{ width: isFullscreen ? '30px' : '24px', height: isFullscreen ? '30px' : '24px', display: 'block' }}
                          >
                            {isFullscreen ? (
                              <path
                                fill="currentColor"
                                d="M14 8h3v11H6v-3h8V8zm8 0v8h8v3H19V8h3zM6 20h11v8h-3v-5H6v-3zm13 0h11v3h-8v5h-3v-8z"
                              />
                            ) : (
                              <path
                                fill="currentColor"
                                d="M6 6h11v3H9v8H6V6zm13 0h11v11h-3V9h-8V6zM6 19h3v8h8v3H6V19zm21 0h3v11H19v-3h8v-8z"
                              />
                            )}
                          </svg>
                        </button>
                      </div>

                      <div className="player-control-item">
                        <button
                          type="button"
                          className="more-options-btn"
                          onClick={() => {
                            setShowMoreMenu(prev => {
                              if (!prev) {
                                setShowSpeedSubmenu(false);
                                setShowQualityMenu(false);
                              }
                              return !prev;
                            });
                            setShowAudioMenu(false);
                          }}
                          title="More options"
                          aria-label="More options"
                          aria-expanded={showMoreMenu}
                        >
                          <svg
                            viewBox="0 0 36 36"
                            aria-hidden="true"
                            style={{ width: isFullscreen ? '30px' : '24px', height: isFullscreen ? '30px' : '24px', display: 'block' }}
                          >
                            <circle cx="18" cy="9" r="3" fill="currentColor" />
                            <circle cx="18" cy="18" r="3" fill="currentColor" />
                            <circle cx="18" cy="27" r="3" fill="currentColor" />
                          </svg>
                        </button>
                        {showMoreMenu && (
                          <div className="more-options-menu">
                            {!showSpeedSubmenu && !showQualityMenu ? (
                              <>
                                <div className="audio-track-menu-title">Options</div>
                                <button
                                  className="audio-track-option"
                                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                                  onClick={() => setShowQualityMenu(true)}
                                >
                                  <span>Quality</span>
                                  <span style={{ opacity: 0.7, fontSize: '0.85em' }}>
                                    {qualityMode === 'auto' ? `Auto (${currentActiveQuality})` : qualityMode} ›
                                  </span>
                                </button>
                                <button
                                  className="audio-track-option"
                                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                                  onClick={() => setShowSpeedSubmenu(true)}
                                >
                                  <span>Playback speed</span>
                                  <span style={{ opacity: 0.7, fontSize: '0.85em' }}>{playbackRate === 1 ? 'Normal' : `${playbackRate}x`} ›</span>
                                </button>
                                <button
                                  className="audio-track-option"
                                  onClick={(event) => {
                                    toggleFullscreen(event);
                                    setShowMoreMenu(false);
                                  }}
                                >
                                  {isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                                </button>
                              </>
                            ) : showQualityMenu ? (
                              <>
                                <div className="audio-track-menu-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                  <button
                                    type="button"
                                    onClick={() => setShowQualityMenu(false)}
                                    style={{ background: 'none', border: 'none', color: 'white', cursor: 'pointer', padding: '0', fontSize: '1.1em', lineHeight: 1 }}
                                    aria-label="Back"
                                  >‹</button>
                                  Quality
                                </div>
                                {['auto', '1080p', '720p', '480p', '360p', '240p'].map((q) => (
                                  <button
                                    key={q}
                                    className={`audio-track-option${qualityMode === q ? ' active' : ''}`}
                                    onClick={() => handleQualityChange(q)}
                                  >
                                    {q === 'auto' ? 'Auto (Recommended)' : q}
                                  </button>
                                ))}
                              </>
                            ) : (
                              <>
                                <div className="audio-track-menu-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                  <button
                                    type="button"
                                    onClick={() => setShowSpeedSubmenu(false)}
                                    style={{ background: 'none', border: 'none', color: 'white', cursor: 'pointer', padding: '0', fontSize: '1.1em', lineHeight: 1 }}
                                    aria-label="Back"
                                  >‹</button>
                                  Playback speed
                                </div>
                                {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => (
                                  <button
                                    key={rate}
                                    className={`audio-track-option${playbackRate === rate ? ' active' : ''}`}
                                    onClick={() => {
                                      setVideoPlaybackRate(rate);
                                      setShowMoreMenu(false);
                                      setShowSpeedSubmenu(false);
                                    }}
                                  >
                                    {rate === 1 ? 'Normal' : `${rate}x`}
                                  </button>
                                ))}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
            {audioError && (
              <Alert variant="warning" className="m-0 rounded-0 text-center fw-bold" style={{ fontSize: '0.85rem' }}>
                <i className="bi bi-exclamation-triangle-fill me-2"></i>
                {audioError}
              </Alert>
            )}
            <div className="p-4 text-center bg-black">
              <p className="text-muted small m-0 fw-medium">
                <i className="bi bi-shield-fill-check me-2 text-primary"></i>
                Encrypted Streaming Active — Content served directly from private Drive Vault via Proxy
              </p>
            </div>
          </Modal.Body>
        </Modal>

        <AdGateModal
          show={showAdGate}
          onHide={() => {
            if (downloadingId) return;
            setShowAdGate(false);
            setPendingDownloadMovie(null);
          }}
          onComplete={completeAdAndDownload}
          movieTitle={pendingDownloadMovie?.title}
        />
      </Container>
    </section>
  );
};

export default ShowsGrid;
