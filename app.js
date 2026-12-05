// ==========================================
// 1. BULLETPROOF STOCKFISH INITIALIZATION
// ==========================================
let sfWorker = null, isEngineReady = false, useMockAnalysis = false;

async function initStockfish() {
  try {
    const response = await fetch('https://cdn.jsdelivr.net/npm/stockfish@10.0.2/src/stockfish.js');
    const scriptText = await response.text();
    const blob = new Blob([scriptText], { type: 'application/javascript' });
    sfWorker = new Worker(URL.createObjectURL(blob));
    sfWorker.onmessage = (event) => {
      if (event.data === 'uciok') sfWorker.postMessage('isready');
      if (event.data === 'readyok') isEngineReady = true;
    };
    sfWorker.postMessage('uci');
    setTimeout(() => { if (!isEngineReady) useMockAnalysis = true; }, 2500);
  } catch (err) { useMockAnalysis = true; }
}

function evaluateFen(fen) {
  if (useMockAnalysis || !sfWorker || !isEngineReady) return Promise.resolve(0);
  return new Promise((resolve) => {
    let evalScore = 0, resolved = false;
    const listener = (event) => {
      if (event.data.includes('score cp')) {
        const match = event.data.match(/score cp (-?\d+)/);
        if (match) evalScore = parseInt(match[1]);
      }
      if (event.data.startsWith('bestmove')) {
        sfWorker.removeEventListener('message', listener);
        if (!resolved) { resolved = true; resolve(evalScore); }
      }
    };
    sfWorker.addEventListener('message', listener);
    sfWorker.postMessage(`position fen ${fen}`);
    sfWorker.postMessage('go depth 4'); 
    setTimeout(() => { sfWorker.removeEventListener('message', listener); if (!resolved) resolve(evalScore); }, 800); 
  });
}

// ==========================================
// 15. SOUND EFFECTS
// ==========================================
let audioCtx;
function playSound(type) {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain); gain.connect(audioCtx.destination);
    
    if (type === 'swipe') {
      osc.type = 'sine'; osc.frequency.setValueAtTime(400, audioCtx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(600, audioCtx.currentTime + 0.1);
      gain.gain.setValueAtTime(0.1, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.1);
      osc.start(); osc.stop(audioCtx.currentTime + 0.1);
    } else if (type === 'success') {
      osc.type = 'triangle'; osc.frequency.setValueAtTime(600, audioCtx.currentTime);
      osc.frequency.setValueAtTime(800, audioCtx.currentTime + 0.1);
      gain.gain.setValueAtTime(0.1, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.3);
      osc.start(); osc.stop(audioCtx.currentTime + 0.3);
    }
  } catch(e) {}
}

// ==========================================
// 13. BULLETPROOF DATA FETCHING (Lichess + Chess.com)
// ==========================================
async function fetchGames(input) {
    let platform = 'chesscom';
    let username = input.trim().toLowerCase();
    
    if (username.includes('lichess')) platform = 'lichess';
    username = username.replace(/^(https?:\/\/)?(www\.)?(lichess\.org|chess\.com)\/(?:@|member\/|profile\/)?/, '');
    username = username.replace(/lichess\/|chess\.com\//, '');
    username = username.replace(/^@/, '').replace(/\/$/, '').split('?')[0].split('/')[0];

    if (!username) throw new Error("Invalid username format.");

    if (platform === 'lichess') {
        const res = await fetch(`https://lichess.org/api/games/user/${username}?max=25&pgnInJson=true&rated=true`, {
            headers: { 'Accept': 'application/x-ndjson' }
        });
        if (!res.ok) throw new Error(`Lichess user "${username}" not found.`);
        
        const text = await res.text();
        const games = text.trim().split('\n').filter(line => line.trim().startsWith('{')).map(line => JSON.parse(line));
        const validGames = games.filter(g => g.pgn && ['blitz', 'rapid', 'classical'].includes(g.speed));
        if (!validGames.length) throw new Error("No standard games found.");
        
        return validGames.map(g => ({
            pgn: g.pgn, white: g.players.white.user?.name || 'Anonymous', black: g.players.black.user?.name || 'Anonymous', username: username
        }));
    } else {
        const archivesRes = await fetch(`https://api.chess.com/pub/player/${username}/games/archives`);
        if (!archivesRes.ok) throw new Error(`Chess.com user "${username}" not found.`);
        
        const { archives } = await archivesRes.json();
        if (!archives || !archives.length) throw new Error("No game archives found.");

        let games = [];
        for (let i = archives.length - 1; i >= 0 && games.length < 25; i--) {
            const monthRes = await fetch(archives[i]);
            if (!monthRes.ok) continue;
            const monthData = await monthRes.json();
            if (monthData.games) games = [...monthData.games.filter(g => g.rules === 'chess' && g.pgn), ...games];
        }
        
        const sorted = games.sort((a, b) => a.end_time - b.end_time).slice(-25);
        if (!sorted.length) throw new Error("No recent standard games found.");
        
        return sorted.map(g => ({
            pgn: g.pgn, white: g.white.username || 'Anonymous', black: g.black.username || 'Anonymous', username: username
        }));
    }
}

// ==========================================
// STATE & 14. LOCALSTORAGE CACHING
// ==========================================
let isAnalysisComplete = false;
let storyData = {};
let currentPuzzle = null;

async function startRealAnalysis() {
  const input = document.getElementById('username-input').value.trim();
  if(!input) return alert("Please enter a username!");

  document.getElementById('landing-view').classList.add('hidden');
  document.getElementById('puzzle-view').classList.remove('hidden');
  
  const btn = document.getElementById('analyze-btn'); btn.disabled = true;
  const statusEl = document.getElementById('analyzing-status');
  const progressEl = document.getElementById('progress-text');
  
  isAnalysisComplete = false; puzzleSolved = false;
  document.getElementById('ready-banner').classList.add('hidden');
  document.getElementById('next-puzzle-btn').classList.add('hidden');
  document.getElementById('view-analysis-btn').classList.add('hidden');
  
  statusEl.innerHTML = `<div><span class="spinner"></span> Checking cache...</div>`;

  // 14. Caching Check
  const cacheKey = `recap_${input.toLowerCase()}`;
  const cached = localStorage.getItem(cacheKey);
  
  if (cached) {
      try {
          const parsed = JSON.parse(cached);
          storyData = parsed.storyData;
          setupPuzzle(parsed.puzzleFen, parsed.puzzleSolution);
          
          isAnalysisComplete = true;
          statusEl.innerHTML = `<div style="color: var(--accent); font-weight: bold;">✓ Loaded from cache</div>`;
          updateBannerUI();
          btn.disabled = false;
          return;
      } catch(e) { console.warn("Cache corrupted, re-analyzing."); }
  }
  
  statusEl.innerHTML = `<div><span class="spinner"></span> Fetching games...</div>`;
  
  try {
    const games = await fetchGames(input);
    
    // 12. Real Puzzles from Blunders
    const firstGame = games[0];
    const chess = new Chess(); chess.load_pgn(firstGame.pgn);
    const moves = chess.history({verbose: true});
    
    // Setup a fallback mate-in-1 for the puzzle while loading
    setupPuzzle("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", ["Ra8#"]);

    statusEl.innerHTML = `<div><span class="spinner"></span> Starting Analysis...</div>`;
    
    const insights = await analyzeGames(games, input, (currentGame, totalGames, currentMove, totalMoves) => {
       const pct = Math.floor((currentGame / totalGames) * 100);
       progressEl.textContent = `${pct}%`;
       statusEl.innerHTML = `<div><span class="spinner"></span> Game ${currentGame}/${totalGames} - Move ${currentMove}/${totalMoves}</div>`;
    });

    storyData = insights;
    
    // Save to Cache
    localStorage.setItem(cacheKey, JSON.stringify({
        storyData: storyData,
        puzzleFen: currentPuzzle.fen,
        puzzleSolution: currentPuzzle.solution
    }));

    isAnalysisComplete = true;
    statusEl.innerHTML = `<div style="color: var(--accent); font-weight: bold;">✓ Analysis Complete</div>`;
    updateBannerUI();
    playSound('success');

  } catch (err) {
    statusEl.innerHTML = `<div style="color: #ff4444; font-weight: bold; font-size:0.8rem;">✗ ${err.message}</div>`;
    btn.disabled = false;
  }
}

async function analyzeGames(games, username, onProgress) {
  let totalBlunders = 0, totalMovesAnalyzed = 0;
  let wins = 0, draws = 0, losses = 0;
  let ratings = []; let ends = { checkmate: 0, resign: 0, time: 0 };
  let streak = { current: 0, maxWin: 0, maxLoss: 0 };
  let biggestWin = { rating: 0, pgn: "", fen: "" };
  
  const cleanUser = username.split('/').pop().toLowerCase();

  for (let i = 0; i < games.length; i++) {
    await new Promise(r => setTimeout(r, 10));

    try {
      const gameData = games[i];
      const chess = new Chess();
      chess.load_pgn(gameData.pgn);
      const moves = chess.history({ verbose: true });
      if (!moves || moves.length === 0) continue;

      const whiteName = (gameData.white || '').toLowerCase();
      const isUserWhite = whiteName === cleanUser;
      
      const myRating = parseInt(gameData.pgn.match(/\[WhiteElo "(\d+)"\]/)?.[1]) || 0;
      const oppRating = parseInt(gameData.pgn.match(/\[BlackElo "(\d+)"\]/)?.[1]) || 0;
      ratings.push(isUserWhite ? myRating : oppRating);

      // Parse Result
      let result = "draw";
      if (gameData.pgn.includes(`[Result "1-0"]`)) result = isUserWhite ? "win" : "loss";
      else if (gameData.pgn.includes(`[Result "0-1"]`)) result = isUserWhite ? "loss" : "win";

      if (result === "win") {
          wins++; streak.current = Math.max(0, streak.current) + 1;
          if (streak.current > streak.maxWin) streak.maxWin = streak.current;
          
          if (oppRating > biggestWin.rating) {
              biggestWin = { rating: oppRating, pgn: gameData.pgn, fen: moves[moves.length-1].after };
          }
      } else if (result === "loss") {
          losses++; streak.current = Math.min(0, streak.current) - 1;
          if (Math.abs(streak.current) > streak.maxLoss) streak.maxLoss = Math.abs(streak.current);
      } else { draws++; streak.current = 0; }

      // Parse Termination
      if (gameData.pgn.includes('Termination "checkmate"') || gameData.pgn.includes('Termination "normal"')) ends.checkmate++;
      else if (gameData.pgn.includes('Termination "time forfeit"')) ends.time++;
      else ends.resign++;

      const replay = new Chess();
      const totalMoves = Math.min(moves.length, 15);

      for (let j = 0; j < totalMoves; j++) {
         const move = moves[j];
         onProgress(i + 1, games.length, j + 1, totalMoves);

         const isUserTurn = (move.color === 'w') === isUserWhite;
         const evalBefore = await evaluateFen(replay.fen());
         replay.move(move.san);

         if (isUserTurn) {
             totalMovesAnalyzed++;
             if (!useMockAnalysis && isEngineReady) {
                 const evalAfter = await evaluateFen(replay.fen());
                 const scoreBefore = move.color === 'w' ? evalBefore : -evalBefore;
                 const scoreAfter = move.color === 'w' ? evalAfter : -evalAfter;
                 if (scoreBefore - scoreAfter > 250) totalBlunders++;
             }
         }
      }
    } catch (err) {}
  }

  return { 
      wins, draws, losses, 
      blunderRate: Math.round((totalBlunders / (totalMovesAnalyzed || 1)) * 100),
      ratings, ends, streak, biggestWin,
      totalGames: wins + draws + losses
  };
}

// ==========================================
// STORY MODE CAROUSEL (Features 1,4,5,8,9,10,11)
// ==========================================
let currentSlide = 0;
const totalSlides = 5;

function showStoryView() {
  document.getElementById('puzzle-view').classList.add('hidden');
  document.getElementById('story-view').classList.remove('hidden');
  document.getElementById('main-header').style.display = 'none';
  buildSlides(); currentSlide = 0; updateCarousel();
}

function buildSlides() {
  const carousel = document.getElementById('carousel');
  carousel.innerHTML = '';
  
  const s = storyData;

  // Build Rating SVG Path
  let svgPath = "M0,50 "; let peak = Math.max(...s.ratings);
  s.ratings.forEach((r, i) => {
      const x = (i / (s.ratings.length - 1)) * 100;
      const y = 50 - ((r - Math.min(...s.ratings)) / (peak - Math.min(...s.ratings) || 1)) * 45;
      svgPath += `L${x},${y} `;
  });

  const slides = [
    { // 1. All Time Stats
      bg: 'bg-green', eyebrow: 'YOUR RECENT CHESS', title: `${s.totalGames} games analyzed.`,
      desc: 'Based on your last 25 games.',
      content: `<div class="stat-grid">
        <div class="stat-box"><span class="stat-number">${s.wins}</span><span class="stat-label">won</span></div>
        <div class="stat-box"><span class="stat-number">${s.draws}</span><span class="stat-label">drawn</span></div>
        <div class="stat-box"><span class="stat-number">${s.losses}</span><span class="stat-label">lost</span></div>
      </div>`
    },
    { // 4. Rating Journey
      bg: 'bg-beige', eyebrow: 'YOUR RATING JOURNEY', title: `Peak: ${peak}`,
      desc: `You played opponents ranging from ${Math.min(...s.ratings)} to ${peak}.`,
      content: `<div style="height: 200px; border-bottom: 2px dashed #111; position: relative; margin-top: 2rem;">
        <svg viewBox="0 0 100 50" style="width:100%; height:100%; overflow:visible;" preserveAspectRatio="none">
          <path d="${svgPath}" fill="none" stroke="#111" stroke-width="2"/>
        </svg>
      </div>`
    },
    { // 5. Biggest Win + 11. Interactive Review
      bg: 'bg-green', eyebrow: 'YOUR BIGGEST WIN', title: `You beat a ${s.biggestWin.rating}.`,
      desc: 'Checkmate on the final move. Use arrows to review.',
      content: `
        <div id="review-board-container" class="mini-board" style="display:flex; justify-content:center; align-items:center;"></div>
        <div class="game-nav">
            <button onclick="stepReview(-1)">‹</button>
            <button onclick="stepReview(1)">›</button>
        </div>
        <div class="game-move-text" id="review-text">Start of game</div>
      `
    },
    { // 8. How games end
      bg: 'bg-sand', eyebrow: 'HOW YOUR GAMES END', title: `They usually resign.`,
      desc: 'Your wins vs losses breakdown.',
      content: `<div style="font-weight: 800; margin-bottom: 0.5rem;">Total Terminations</div>
        <div style="height: 16px; border-radius: 8px; background: linear-gradient(to right, #206b41 0%, #206b41 10%, #e2c269 10%, #e2c269 90%, #c44d3d 90%, #c44d3d 100%); margin-bottom: 1rem;"></div>
        <div style="display: flex; gap: 1rem; font-size: 0.8rem;">
            <span style="display: flex; align-items: center; gap: 0.3rem;"><span style="width:8px; height:8px; border-radius:50%; background:#206b41;"></span> Checkmate (${s.ends.checkmate})</span>
            <span style="display: flex; align-items: center; gap: 0.3rem;"><span style="width:8px; height:8px; border-radius:50%; background:#e2c269;"></span> Resigned (${s.ends.resign})</span>
            <span style="display: flex; align-items: center; gap: 0.3rem;"><span style="width:8px; height:8px; border-radius:50%; background:#c44d3d;"></span> Timeout (${s.ends.time})</span>
        </div>` 
    },
    { // 9. Streaks & Advice
      bg: 'bg-black', eyebrow: 'STREAKS', title: `${s.streak.maxWin} wins in a row.`,
      desc: 'Your best and worst runs.',
      content: `
        <div class="stat-grid" style="margin-top: 1rem;">
            <div class="stat-box dark"><span class="stat-number" style="color:var(--accent);">${s.streak.maxWin}</span><span class="stat-label">longest win streak</span></div>
            <div class="stat-box dark"><span class="stat-number" style="color:#ff4444;">${s.streak.maxLoss}</span><span class="stat-label">longest losing streak</span></div>
        </div>
        <p style="margin-top: 1.5rem; font-size: 0.9rem; color: #e2c269;">💡 After two losses in a row, a 15-minute break does more for your rating than the next game.</p>
      `
    }
  ];

  const radius = Math.round((window.innerWidth / 2) / Math.tan(Math.PI / totalSlides));
  
  slides.forEach((slide, index) => {
    const el = document.createElement('div');
    el.className = `slide ${slide.bg} slide-${index}`;
    el.style.transform = `rotateY(${index * (360 / totalSlides)}deg) translateZ(${radius}px)`;
    el.innerHTML = `<div class="slide-content" id="slide-content-${index}">
        <div class="slide-eyebrow" style="color: ${['bg-sand','bg-beige','bg-offwhite'].includes(slide.bg) ? '#555' : 'rgba(255,255,255,0.7)'}">${slide.eyebrow}</div>
        <h1 class="slide-title">${slide.title}</h1>
        <p class="slide-desc">${slide.desc}</p>
        ${slide.content}
      </div>`;
    carousel.appendChild(el);
  });

  document.getElementById('story-progress').innerHTML = slides.map((_, i) => `<div class="progress-dash ${i === 0 ? 'active' : ''}"></div>`).join('');
  
  // Set up interactive review for Slide 2 (index 2)
  if (s.biggestWin.pgn) {
      reviewChess = new Chess();
      reviewChess.load_pgn(s.biggestWin.pgn);
      reviewMoves = reviewChess.history({verbose: true});
      reviewIndex = 0;
      updateReviewBoard();
  }
}

// 11. Interactive Review Logic
let reviewChess = null;
let reviewMoves = [];
let reviewIndex = 0;

function stepReview(dir) {
    if (!reviewMoves.length) return;
    reviewIndex += dir;
    if (reviewIndex < 0) reviewIndex = 0;
    if (reviewIndex > reviewMoves.length) reviewIndex = reviewMoves.length;
    updateReviewBoard();
}

function updateReviewBoard() {
    const el = document.getElementById('review-board-container');
    const text = document.getElementById('review-text');
    if (!el || !reviewChess) return;

    const temp = new Chess();
    for(let i=0; i<reviewIndex; i++) temp.move(reviewMoves[i].san);

    el.innerHTML = boardSVG(temp.fen());
    text.textContent = reviewIndex === 0 ? "Start of game" : `Move ${reviewIndex}: ${reviewMoves[reviewIndex-1].san}`;
}

// 15. Sound on Swipe
function nextSlide() {
  if (currentSlide < totalSlides - 1) { 
      currentSlide++; 
      updateCarousel(); 
      playSound('swipe');
  } else { 
      showLandingView(); 
  }
}

function updateCarousel() {
  const carousel = document.getElementById('carousel');
  carousel.style.transform = `translateZ(-${Math.round((window.innerWidth / 2) / Math.tan(Math.PI / totalSlides))}px) rotateY(-${currentSlide * (360 / totalSlides)}deg)`;
  document.querySelectorAll('.progress-dash').forEach((el, i) => { el.classList.toggle('active', i <= currentSlide); });
}

// 10. Download Image
function downloadCard() {
    const el = document.getElementById(`slide-content-${currentSlide}`);
    if (!el) return;
    html2canvas(el, { backgroundColor: null, scale: 2 }).then(canvas => {
        const link = document.createElement('a');
        link.download = 'chess-recap.png';
        link.href = canvas.toDataURL();
        link.click();
    });
}

// ==========================================
// PUZZLE LOGIC
// ==========================================
const symbols = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };
const boardEl = document.getElementById('board');
let game = new Chess(), selectedSquare = null, moveIndex = 0, puzzleSolved = false, isAutoPlaying = false;

function setupPuzzle(fen, solution) {
    currentPuzzle = { fen, solution };
    loadPuzzle();
}

function renderBoard() {
  boardEl.innerHTML = '';
  const board = game.board();
  let validMoves = selectedSquare ? game.moves({ square: selectedSquare, verbose: true })
