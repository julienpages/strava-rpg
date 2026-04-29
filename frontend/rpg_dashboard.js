// ============================================
// REAL WORLD RPG — Dashboard Controller
// ============================================
// Garde la connexion Strava/Supabase existante.
// Remplace le système de points/tiles par XP + classes + quêtes.

window.AppState = {
  currentUser:   null,
  activities:    [],
  tiles:         [],
  rpgProfile:    null,
  allQuests:     [],
  activeQuests:  [],
  syncInProgress: false
};

// ============================================
// INIT
// ============================================
async function initDashboard() {
  const tokens = window.StravaAuth.getStoredTokens();
  if (!tokens) { showScreen('login-screen'); return; }

  showScreen('loading-screen');
  updateLoadingStatus('Connexion à Strava...');

  try {
    const athlete = await window.StravaAPI.getAthlete();

    updateLoadingStatus('Chargement du profil...');
    const dbUser = await window.DB.UserDB.upsert({
      strava_id:             athlete.id,
      username:              athlete.username || `${athlete.firstname} ${athlete.lastname}`,
      firstname:             athlete.firstname,
      lastname:              athlete.lastname,
      avatar_url:            athlete.profile,
      city:                  athlete.city,
      country:               athlete.country,
      strava_access_token:   tokens.access_token,
      strava_refresh_token:  tokens.refresh_token,
      strava_token_expires_at: tokens.expires_at
    });

    window.AppState.currentUser = { ...athlete, db_id: dbUser?.id };
    const stored = window.StravaAuth.getStoredTokens();
    stored.athlete = window.AppState.currentUser;
    localStorage.setItem('strava_tokens', JSON.stringify(stored));

    updateLoadingStatus('Chargement du profil RPG...');
    await loadRPGProfile();

    updateLoadingStatus('Chargement des activités...');
    await loadUserActivities();

    updateLoadingStatus('Chargement des zones...');
    await loadUserTiles();

    updateLoadingStatus('Chargement des quêtes...');
    await loadQuests();

    updateLoadingStatus('Préparation de la carte...');
    showScreen('main-screen');
    window.MapEngine.initMap('map');
    window.MapEngine.syncAndDisplay();

    if (window.AppState.tiles.length > 0) {
      setTimeout(() => window.MapEngine.fitToUserTiles(window.AppState.tiles), 500);
    }

    renderAll();

    if (window.AppState.tiles.length === 0) {
      setTimeout(() => syncStravaActivities(), 1200);
    }

  } catch (e) {
    console.error('Init error:', e);
    if (e.message?.includes('Token') || e.message?.includes('auth')) {
      window.StravaAuth.clearTokens();
      showScreen('login-screen');
    } else {
      showNotification('Erreur de connexion: ' + e.message, 'error', 6000);
      showScreen('login-screen');
    }
  }
}

// ============================================
// DATA LOADING
// ============================================
async function loadRPGProfile() {
  const userId = window.AppState.currentUser?.db_id;
  if (!userId) return;
  window.AppState.rpgProfile = await window.DB.RPGDB.getProfile(userId);
}

async function loadUserActivities() {
  const userId = window.AppState.currentUser?.db_id;
  if (!userId) return;
  window.AppState.activities = await window.DB.ActivitiesDB.getUserActivities(userId, 50);
}

async function loadUserTiles() {
  const userId = window.AppState.currentUser?.db_id;
  if (!userId) return;
  window.AppState.tiles = await window.DB.TilesDB.getUserTiles(userId);
}

async function loadQuests() {
  const userId = window.AppState.currentUser?.db_id;
  if (!userId) return;

  window.AppState.allQuests = await window.DB.RPGDB.getQuests();

  // Expirer les vieilles quêtes
  await window.DB.RPGDB.expireOldQuests(userId);

  // Charger quêtes actives
  window.AppState.activeQuests = await window.DB.RPGDB.getActiveQuests(userId);

  // Assigner de nouvelles quêtes si besoin
  await ensureQuestsAssigned();

  // Recharger après assignation
  window.AppState.activeQuests = await window.DB.RPGDB.getActiveQuests(userId);
}

async function ensureQuestsAssigned() {
  const userId   = window.AppState.currentUser?.db_id;
  const allQ     = window.AppState.allQuests;
  const activeQ  = window.AppState.activeQuests;
  const { QuestAssigner } = window.RPGEngine;

  // Classes sans quête quotidienne active
  const coveredDaily  = QuestAssigner.coveredClasses(activeQ, 'daily');
  const coveredWeekly = QuestAssigner.coveredClasses(activeQ, 'weekly');

  const dailyExpiry  = QuestAssigner.dailyExpiry();
  const weeklyExpiry = QuestAssigner.weeklyExpiry();

  for (const cls of ['sprinter', 'grimpeur', 'explorateur', 'any']) {
    if (!coveredDaily.has(cls)) {
      const q = QuestAssigner.pickRandom(allQ, cls, 'daily');
      if (q) {
        await window.DB.RPGDB.assignQuest(userId, q.id, dailyExpiry).catch(() => {});
      }
    }
    if (cls !== 'any' && !coveredWeekly.has(cls)) {
      const q = QuestAssigner.pickRandom(allQ, cls, 'weekly');
      if (q) {
        await window.DB.RPGDB.assignQuest(userId, q.id, weeklyExpiry).catch(() => {});
      }
    }
  }
}

// ============================================
// STRAVA SYNC — CONNEXION API CONSERVÉE
// ============================================
async function syncStravaActivities() {
  if (window.AppState.syncInProgress) return;
  window.AppState.syncInProgress = true;

  const syncBtn = document.getElementById('sync-btn');
  if (syncBtn) { syncBtn.innerHTML = '<span class="spin">⟳</span> Sync...'; syncBtn.disabled = true; }

  showNotification('🔄 Synchronisation Strava...', 'info');

  try {
    const since          = Math.floor(Date.now() / 1000) - 2 * 365 * 24 * 3600;
    const stravaActivities = await window.StravaAPI.getAllActivities(since);

    showNotification(`📥 ${stravaActivities.length} activités trouvées`, 'info');

    let processed = 0;
    let newTilesTotal = 0;

    for (const act of stravaActivities) {
      let actData = act;
      if (!act.map?.summary_polyline && !act.map?.polyline) {
        try { actData = await window.StravaAPI.getActivity(act.id); } catch (_) {}
      }

      // Sauvegarder l'activité en DB (connexion API existante conservée)
      const dbActivity = await window.DB.ActivitiesDB.upsert({
        strava_activity_id:    actData.id,
        user_id:               window.AppState.currentUser.db_id,
        name:                  actData.name,
        sport_type:            actData.sport_type || actData.type,
        start_date:            actData.start_date,
        distance:              actData.distance,
        moving_time:           actData.moving_time,
        elapsed_time:          actData.elapsed_time,
        total_elevation_gain:  actData.total_elevation_gain,
        average_speed:         actData.average_speed,
        max_speed:             actData.max_speed,
        calories:              actData.calories,
        polyline:              actData.map?.summary_polyline || actData.map?.polyline
      });

      // Traitement des tiles (système de tuiles conservé pour XP explorateur)
      let newTilesCount = 0;
      if (!dbActivity?.processed && dbActivity?.id) {
        actData.db_id = dbActivity.id;
        const result = await window.TileEngine.ActivityProcessor.processActivity(
          actData, window.AppState.currentUser.db_id
        );
        if (result.totalTiles > 0) {
          newTilesCount = result.tilesNew;
          await window.DB.ActivitiesDB.markProcessed(
            dbActivity.id, result.tilesNew, 0, result.tilesNew
          );
          newTilesTotal += result.tilesNew;
        }
      } else if (dbActivity?.new_tiles_count) {
        newTilesCount = dbActivity.new_tiles_count;
      }

      // === RPG XP (nouveau système) ===
      if (dbActivity?.id && !dbActivity?.rpg_processed) {
        actData.new_tiles_count = newTilesCount;
        await processRPGForActivity({ ...actData, id: dbActivity.id }, newTilesCount);
      }

      processed++;
      updateSyncProgress(processed, stravaActivities.length);
    }

    // Mettre à jour les stats utilisateur (leaderboard legacy conservé)
    await updateUserStats();
    await loadRPGProfile();
    await loadUserActivities();
    await loadUserTiles();
    await loadQuests();

    renderAll();

    if (window.AppState.tiles.length > 0) {
      window.MapEngine.fitToUserTiles(window.AppState.tiles);
    }
    window.MapEngine.loadVisibleTiles();

    showNotification(`✅ Sync terminée! +${newTilesTotal} zones explorées`, 'success', 5000);

  } catch (e) {
    console.error('Sync error:', e);
    showNotification('❌ Erreur: ' + e.message, 'error');
  }

  if (syncBtn) { syncBtn.innerHTML = '⟳ Synchroniser'; syncBtn.disabled = false; }
  window.AppState.syncInProgress = false;
}

// ============================================
// RPG XP PROCESSING
// ============================================
async function processRPGForActivity(activity, newTilesCount = 0) {
  const userId   = window.AppState.currentUser?.db_id;
  const { XPEngine, QuestEngine } = window.RPGEngine;

  // 1. Calculer XP
  const xp = XPEngine.calculate(activity, newTilesCount);
  if (xp.total === 0) return;

  // 2. Ajouter XP au profil (via fonction SQL)
  try {
    const updatedProfile = await window.DB.RPGDB.addXP(
      userId, xp.xp_base, xp.xp_sprinter, xp.xp_grimpeur, xp.xp_explorateur
    );
    window.AppState.rpgProfile = updatedProfile;
  } catch (e) {
    console.error('addXP error:', e);
  }

  // 3. Marquer l'activité comme traitée RPG
  await window.DB.ActivitiesDB.markRPGProcessed(activity.id, xp).catch(() => {});

  // 4. Logger l'événement XP
  await window.DB.RPGDB.logXPEvent(userId, {
    activity_id:    activity.id,
    xp_base:        xp.xp_base,
    xp_sprinter:    xp.xp_sprinter,
    xp_grimpeur:    xp.xp_grimpeur,
    xp_explorateur: xp.xp_explorateur,
    total_xp:       xp.total,
    event_type:     'activity',
    description:    `${activity.name}: +${xp.total} XP`
  }).catch(() => {});

  // 5. Vérifier les quêtes
  await processQuestsForActivity(activity, newTilesCount);
}

async function processQuestsForActivity(activity, newTilesCount = 0) {
  const userId  = window.AppState.currentUser?.db_id;
  const active  = window.AppState.activeQuests;
  const { QuestEngine } = window.RPGEngine;

  for (const pq of active) {
    if (pq.status !== 'active') continue;
    const quest = pq.quest;
    if (!quest) continue;

    if (['daily', 'epic', 'legendary'].includes(quest.quest_type)) {
      const done = QuestEngine.checkActivity(quest, activity, newTilesCount);
      if (done) {
        await completeQuest(pq, activity);
      }
    } else if (quest.quest_type === 'weekly') {
      const newProgress = QuestEngine.updateWeeklyProgress(
        quest, pq.progress || {}, activity, newTilesCount
      );
      await window.DB.RPGDB.updateQuestProgress(pq.id, newProgress).catch(() => {});
      pq.progress = newProgress;

      if (QuestEngine.isWeeklyComplete(quest, newProgress)) {
        await completeQuest(pq, activity);
      }
    }
  }
}

async function completeQuest(playerQuest, activity) {
  const userId = window.AppState.currentUser?.db_id;
  const xpReward = playerQuest.quest?.xp_reward || 0;

  await window.DB.RPGDB.completeQuest(
    playerQuest.id, userId, activity.id, xpReward
  ).catch(() => {});

  if (xpReward > 0) {
    await window.DB.RPGDB.addXP(userId, xpReward, 0, 0, 0).catch(() => {});
    await window.DB.RPGDB.logXPEvent(userId, {
      quest_id:    playerQuest.quest_id,
      activity_id: activity.id,
      xp_base:     xpReward,
      total_xp:    xpReward,
      event_type:  'quest',
      description: `Quête accomplie: ${playerQuest.quest?.title}`
    }).catch(() => {});
  }

  playerQuest.status = 'completed';
  showQuestCompleteNotif(playerQuest.quest);
}

function showQuestCompleteNotif(quest) {
  if (!quest) return;
  const { RARITY_DATA } = window.RPGEngine;
  const rarity = RARITY_DATA[quest.rarity] || RARITY_DATA.common;
  showNotification(
    `${quest.icon} Quête accomplie! "${quest.title}" +${quest.xp_reward} XP`,
    'success', 6000
  );
}

// ============================================
// LEGACY STATS UPDATE (leaderboard tiles conservé)
// ============================================
async function updateUserStats() {
  const userId = window.AppState.currentUser?.db_id;
  if (!userId) return;

  const tiles      = await window.DB.TilesDB.getUserTiles(userId);
  const activities = await window.DB.ActivitiesDB.getUserActivities(userId, 200);

  const totalElev  = activities.reduce((s, a) => s + (a.total_elevation_gain || 0), 0);
  const streak     = calculateStreak(activities);

  await window.DB.UserDB.updateStats(userId, {
    tiles_count:      tiles.length,
    current_streak:   streak.current,
    longest_streak:   streak.longest,
    last_activity_date: activities[0]?.start_date
  });

  const season = window.DB.getCurrentSeason();
  await window.DB.LeaderboardDB.upsertScore(userId, season, {
    total_points:      0,
    tiles_count:       tiles.length,
    activities_count:  activities.length,
    total_distance:    activities.reduce((s, a) => s + (a.distance || 0), 0),
    total_elevation:   totalElev
  });
}

function calculateStreak(activities) {
  if (!activities.length) return { current: 0, longest: 0 };
  const dates = activities
    .map(a => new Date(a.start_date).toDateString())
    .filter((v, i, arr) => arr.indexOf(v) === i)
    .sort((a, b) => new Date(b) - new Date(a));

  const lastDate = new Date(dates[0]);
  const daysDiff = Math.floor((new Date() - lastDate) / 86400000);
  if (daysDiff > 1) return { current: 0, longest: 1 };

  let streak = 1;
  let longest = 1;
  for (let i = 1; i < dates.length; i++) {
    const diff = Math.floor((new Date(dates[i - 1]) - new Date(dates[i])) / 86400000);
    if (diff === 1) { streak++; longest = Math.max(longest, streak); }
    else break;
  }
  return { current: streak, longest };
}

function updateSyncProgress(current, total) {
  const pct = Math.round((current / total) * 100);
  const el  = document.getElementById('sync-progress');
  if (el) el.style.width = pct + '%';
  setTimeout(() => { if (el) el.style.width = '0%'; }, 1000);
}

// ============================================
// RENDERING
// ============================================
function renderAll() {
  renderCharBadge();
  renderCharacterCard();
  renderClassBars();
  renderStats();
  renderQuests();
  renderActivitiesList();
  renderLeaderboard();
  renderUserProfile();
}

function renderUserProfile() {
  const user = window.AppState.currentUser;
  if (!user) return;
  const el = document.getElementById('user-profile');
  if (!el) return;
  el.innerHTML = `
    <div class="user-avatar" style="${user.profile ? `background-image:url('${user.profile}')` : ''}">
      ${!user.profile ? (user.firstname?.[0] || '?') : ''}
    </div>
    <div class="user-info">
      <div class="user-name">${user.firstname} ${user.lastname}</div>
      <div class="user-location">${user.city || ''} ${user.country || ''}</div>
    </div>
  `;
}

function renderCharBadge() {
  const profile = window.AppState.rpgProfile;
  const badge   = document.getElementById('char-badge');
  if (!badge) return;

  if (!profile) { badge.style.display = 'none'; return; }

  const { CLASS_DATA, getClassTitle } = window.RPGEngine;
  const cls     = profile.dominant_class || 'explorateur';
  const clsData = CLASS_DATA[cls];
  const titleData = getClassTitle(cls, profile[`level_${cls}`] || 1);

  document.getElementById('char-badge-icon').textContent  = clsData.icon;
  document.getElementById('char-badge-label').textContent = `${titleData.title} · Niv.${profile.level || 1}`;
  badge.className = `char-badge badge-${cls}`;
  badge.style.display = 'flex';
}

function renderCharacterCard() {
  const profile  = window.AppState.rpgProfile;
  const user     = window.AppState.currentUser;
  const { CLASS_DATA, LevelSystem, getClassTitle } = window.RPGEngine;

  const cls      = profile?.dominant_class || 'explorateur';
  const clsData  = CLASS_DATA[cls];
  const level    = profile?.level || 1;
  const totalXp  = profile?.total_xp || 0;
  const classLevel = profile?.[`level_${cls}`] || 1;
  const titleData  = getClassTitle(cls, classLevel);
  const progress   = LevelSystem.progressInLevel(totalXp);

  // Update card class for glow colour
  const card = document.getElementById('char-card');
  if (card) card.className = `character-card ${cls}`;

  el('char-class-icon').textContent   = clsData.icon;
  el('char-class-name').textContent   = clsData.label;
  el('char-player-name').textContent  = user ? `${user.firstname} ${user.lastname}` : '—';
  el('char-title').textContent        = `${titleData.icon} ${titleData.title}`;
  el('char-level').textContent        = level;
  el('char-xp-text').textContent      = `${progress.current.toLocaleString()} / ${progress.needed.toLocaleString()} XP`;
  el('char-xp-bar').style.width       = `${progress.percent}%`;

  if (user?.profile) {
    const av = document.getElementById('char-avatar');
    if (av) {
      av.style.backgroundImage = `url('${user.profile}')`;
      av.style.backgroundSize  = 'cover';
    }
  }
}

function renderClassBars() {
  const profile = window.AppState.rpgProfile;
  const { LevelSystem, getClassTitle } = window.RPGEngine;

  for (const cls of ['sprinter', 'grimpeur', 'explorateur']) {
    const xp       = profile?.[`xp_${cls}`]    || 0;
    const level    = profile?.[`level_${cls}`]  || 1;
    const progress = LevelSystem.progressInLevel(xp);
    const titleData = getClassTitle(cls, level);
    const isDominant = (profile?.dominant_class === cls);

    const card = document.getElementById(`classcard-${cls}`);
    if (card) {
      card.classList.toggle('dominant', isDominant);
    }
    el(`cblvl-${cls}`).textContent   = `Niv. ${level}`;
    el(`cbtitle-${cls}`).textContent = `${titleData.icon} ${titleData.title}`;
    el(`cbbar-${cls}`).style.width   = `${progress.percent}%`;
    el(`cbxp-${cls}`).textContent    = `${xp.toLocaleString()} XP · ${progress.current}/${progress.needed} pour niv.${level + 1}`;
  }
}

function renderStats() {
  const activities = window.AppState.activities;
  const tiles      = window.AppState.tiles;
  const profile    = window.AppState.rpgProfile;
  const { GamifiedStats } = window.TileEngine;

  const totalDist  = activities.reduce((s, a) => s + (a.distance || 0), 0);
  const totalElev  = activities.reduce((s, a) => s + (a.total_elevation_gain || 0), 0);
  const streak     = calculateStreak(activities);
  const distFmt    = GamifiedStats.formatDistance(totalDist);
  const elevFmt    = GamifiedStats.formatElevation(totalElev);

  setStatCard('stat-distance', `${distFmt.value} ${distFmt.unit}`, distFmt.fun || 'Distance totale', '🛣️');
  setStatCard('stat-elevation', `${elevFmt.value} ${elevFmt.unit}`, elevFmt.fun, '⛰️');
  setStatCard('stat-tiles', tiles.length.toLocaleString(), 'Zones découvertes', '🗺️');
  setStatCard('stat-activities', activities.length.toString(), 'Activités totales', '🏆');
  setStatCard('stat-streak', `${streak.current} j`, `Record: ${streak.longest} j`, '🔥');
  setStatCard('stat-quests', (profile?.quests_completed || 0).toString(), 'Quêtes accomplies', '📜');
}

function setStatCard(id, value, subtitle, icon) {
  const el2 = document.getElementById(id);
  if (!el2) return;
  el2.querySelector('.stat-value').textContent = value;
  el2.querySelector('.stat-sub').textContent   = subtitle;
  el2.querySelector('.stat-icon').textContent  = icon;
}

// ============================================
// QUESTS RENDERING
// ============================================
function renderQuests() {
  const active    = window.AppState.activeQuests;
  const allQuests = window.AppState.allQuests;
  const { RARITY_DATA, RPGFormat, QuestEngine } = window.RPGEngine;

  // Séparer par type
  const daily   = active.filter(pq => pq.quest?.quest_type === 'daily');
  const weekly  = active.filter(pq => pq.quest?.quest_type === 'weekly');
  const epics   = allQuests.filter(q => q.quest_type === 'epic' || q.quest_type === 'legendary');

  renderQuestList('daily-quests',   daily,  'active',    RARITY_DATA, RPGFormat, QuestEngine);
  renderQuestList('weekly-quests',  weekly, 'weekly',    RARITY_DATA, RPGFormat, QuestEngine);
  renderEpicList('epic-quests', epics, active);
}

function renderQuestList(containerId, playerQuests, mode, RARITY_DATA, RPGFormat, QuestEngine) {
  const container = document.getElementById(containerId);
  if (!container) return;

  if (playerQuests.length === 0) {
    container.innerHTML = '<div class="empty-state">Aucune quête active — Synchronisez Strava</div>';
    return;
  }

  container.innerHTML = playerQuests.map(pq => {
    const q = pq.quest;
    if (!q) return '';
    const rarity    = RARITY_DATA[q.rarity] || RARITY_DATA.common;
    const timeLeft  = RPGFormat.timeLeft(pq.expires_at);
    const conds     = RPGFormat.questConditions(q);
    const isComplete = (pq.status === 'completed');

    let progressHtml = '';
    if (mode === 'weekly' && !isComplete) {
      const pct  = QuestEngine.weeklyPercent(q, pq.progress || {});
      const text = QuestEngine.weeklyProgressText(q, pq.progress || {});
      progressHtml = `
        <div class="quest-progress-bar">
          <div class="quest-progress-fill" style="width:${pct}%"></div>
        </div>
        <div class="quest-progress-text">${text || '0 / ?'}</div>
      `;
    }

    return `
      <div class="quest-card ${q.rarity} ${isComplete ? 'quest-done' : ''}" style="--rarity-color:${rarity.color}; --rarity-glow:${rarity.glow}">
        <div class="quest-card-header">
          <span class="quest-icon">${q.icon}</span>
          <div class="quest-meta">
            <span class="quest-rarity-badge" style="color:${rarity.color}">${rarity.label.toUpperCase()}</span>
            ${timeLeft ? `<span class="quest-timer">⏱ ${timeLeft}</span>` : ''}
          </div>
          ${isComplete ? '<span class="quest-done-badge">✓ ACCOMPLIE</span>' : ''}
        </div>
        <div class="quest-title">${q.title}</div>
        ${q.lore ? `<div class="quest-lore">"${q.lore}"</div>` : ''}
        <div class="quest-desc">${q.description}</div>
        ${conds ? `<div class="quest-conds">📋 ${conds}</div>` : ''}
        ${progressHtml}
        <div class="quest-reward">+${q.xp_reward} XP ${getClassIcon(q.class)}</div>
      </div>
    `;
  }).join('');
}

function renderEpicList(containerId, quests, activePlayerQuests) {
  const container = document.getElementById(containerId);
  if (!container) return;

  const { RARITY_DATA, RPGFormat } = window.RPGEngine;
  const completedSlugs = new Set(
    activePlayerQuests
      .filter(pq => pq.status === 'completed')
      .map(pq => pq.quest?.slug)
  );

  container.innerHTML = quests.map(q => {
    const rarity    = RARITY_DATA[q.rarity] || RARITY_DATA.epic;
    const conds     = RPGFormat.questConditions(q);
    const isDone    = completedSlugs.has(q.slug);

    return `
      <div class="quest-card ${q.rarity} ${isDone ? 'quest-done' : ''}" style="--rarity-color:${rarity.color}; --rarity-glow:${rarity.glow}">
        <div class="quest-card-header">
          <span class="quest-icon">${q.icon}</span>
          <div class="quest-meta">
            <span class="quest-rarity-badge" style="color:${rarity.color}">${rarity.label.toUpperCase()}</span>
          </div>
          ${isDone ? '<span class="quest-done-badge">✓ ACCOMPLIE</span>' : ''}
        </div>
        <div class="quest-title">${q.title}</div>
        ${q.lore ? `<div class="quest-lore">"${q.lore}"</div>` : ''}
        <div class="quest-desc">${q.description}</div>
        ${conds ? `<div class="quest-conds">📋 ${conds}</div>` : ''}
        <div class="quest-reward">+${q.xp_reward} XP ${getClassIcon(q.class)}</div>
      </div>
    `;
  }).join('') || '<div class="empty-state">Aucun défi épique disponible</div>';
}

function getClassIcon(cls) {
  const icons = { sprinter: '⚡', grimpeur: '⛰️', explorateur: '🗺️', any: '' };
  return icons[cls] || '';
}

// ============================================
// ACTIVITIES LIST
// ============================================
function renderActivitiesList() {
  const el2 = document.getElementById('activities-list');
  if (!el2) return;

  const { GamifiedStats } = window.TileEngine;
  const { RPGFormat } = window.RPGEngine;
  const sports = {
    Run: '🏃', Ride: '🚴', Walk: '🚶', Hike: '⛰️',
    Swim: '🏊', Ski: '⛷️', Default: '💪'
  };

  const html = window.AppState.activities.slice(0, 20).map(act => {
    const sport    = Object.keys(sports).find(k => (act.sport_type || '').includes(k)) || 'Default';
    const dist     = GamifiedStats.formatDistance(act.distance || 0);
    const time     = GamifiedStats.formatTime(act.moving_time || 0);
    const date     = new Date(act.start_date).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
    const totalXP  = (act.xp_base || 0) + (act.xp_sprinter || 0) + (act.xp_grimpeur || 0) + (act.xp_explorateur || 0);
    const xpBreakdown = act.rpg_processed
      ? RPGFormat.xpGain({ xp_base: act.xp_base || 0, xp_sprinter: act.xp_sprinter || 0, xp_grimpeur: act.xp_grimpeur || 0, xp_explorateur: act.xp_explorateur || 0 })
      : null;

    return `
      <div class="activity-item" onclick="Dashboard.showActivityOnMap('${act.strava_activity_id}')">
        <div class="activity-icon">${sports[sport]}</div>
        <div class="activity-info">
          <div class="activity-name">${act.name || 'Activité'}</div>
          <div class="activity-meta">${date} · ${dist.value}${dist.unit} · ${time}${act.total_elevation_gain > 0 ? ` · ${Math.round(act.total_elevation_gain)}m D+` : ''}</div>
          ${xpBreakdown ? `<div class="activity-xp-breakdown">${xpBreakdown}</div>` : ''}
        </div>
        <div class="activity-points">
          ${totalXP > 0 ? `<span class="xp-badge">+${totalXP} XP</span>` : ''}
          ${act.new_tiles_count ? `<span class="tiles-badge">${act.new_tiles_count} 🗺️</span>` : ''}
        </div>
      </div>
    `;
  }).join('');

  el2.innerHTML = html || '<div class="empty-state">Aucune activité — Synchronisez Strava!</div>';
}

// ============================================
// LEADERBOARD RPG
// ============================================
async function renderLeaderboard() {
  const container = document.getElementById('rpg-leaderboard');
  if (!container) return;

  try {
    const scores = await window.DB.RPGDB.getLeaderboard(20);
    const { CLASS_DATA, getClassTitle } = window.RPGEngine;
    const myId   = window.AppState.currentUser?.db_id;
    const medals = ['🥇', '🥈', '🥉'];

    container.innerHTML = scores.map((s, i) => {
      const cls       = s.dominant_class || 'explorateur';
      const clsData   = CLASS_DATA[cls];
      const titleData = getClassTitle(cls, s.level || 1);
      const isMe      = s.user_id === myId;

      return `
        <div class="leaderboard-item ${isMe ? 'is-me' : ''}">
          <div class="rank">${medals[i] || (i + 1)}</div>
          <div class="lb-avatar lb-avatar-${cls}">${s.username?.[0]?.toUpperCase() || '?'}</div>
          <div class="lb-info">
            <div class="lb-name">${s.username || 'Aventurier'} ${isMe ? '(vous)' : ''}</div>
            <div class="lb-sub">${clsData.icon} ${titleData.title} · ${s.quests_completed || 0} quêtes</div>
          </div>
          <div class="lb-score lb-score-${cls}">
            <div class="lb-xp">${(s.total_xp || 0).toLocaleString()} XP</div>
            <div class="lb-level">Niv.${s.level || 1}</div>
          </div>
        </div>
      `;
    }).join('') || '<div class="empty-state">Classement vide — Soyez le premier!</div>';

  } catch (e) {
    if (container) container.innerHTML = '<div class="empty-state">Classement indisponible</div>';
  }
}

// ============================================
// MAP
// ============================================
async function showActivityOnMap(stravaId) {
  try {
    const activity = await window.StravaAPI.getActivity(stravaId);
    if (activity.map?.polyline || activity.map?.summary_polyline) {
      const polyline = activity.map.polyline || activity.map.summary_polyline;
      const points   = window.TileEngine.PolylineDecoder.decode(polyline);
      window.MapEngine.renderActivityTrack(points);
      switchTab('carte');
    }
  } catch (e) {
    showNotification('Erreur: ' + e.message, 'error');
  }
}

// ============================================
// UI HELPERS
// ============================================
function el(id) {
  const node = document.getElementById(id);
  return node || { textContent: '', style: {}, className: '' };
}

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const s = document.getElementById(id);
  if (s) s.classList.add('active');
}

function updateLoadingStatus(msg) {
  const e = document.getElementById('loading-status');
  if (e) e.textContent = msg;
}

function switchTab(tab) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
  document.querySelector(`[data-tab="${tab}"]`)?.classList.add('active');
  document.getElementById(`tab-${tab}`)?.classList.add('active');

  if (tab === 'carte') {
    setTimeout(() => window.MapEngine?.map?.invalidateSize(), 100);
  }
  if (tab === 'classement') {
    renderLeaderboard();
  }
}

function showNotification(message, type = 'info', duration = 3000) {
  const container = document.getElementById('notifications');
  if (!container) return;
  const note = document.createElement('div');
  note.className = `notification notif-${type}`;
  note.textContent = message;
  container.appendChild(note);
  setTimeout(() => note.classList.add('show'), 10);
  setTimeout(() => {
    note.classList.remove('show');
    setTimeout(() => note.remove(), 300);
  }, duration);
}

function loginWithStrava()       { window.StravaAuth.initiateOAuth(); }
function logout()                { window.StravaAuth.clearTokens(); window.AppState.currentUser = null; showScreen('login-screen'); }

async function handleOAuthCallback() {
  const params = new URLSearchParams(window.location.search);
  const code   = params.get('code');
  const error  = params.get('error');
  if (error)  { window.location.href = '/?error=' + error; return; }
  if (!code)  { window.location.href = '/'; return; }
  try {
    const tokenData = await window.StravaAuth.exchangeCodeForToken(code);
    window.StravaAuth.saveTokens(tokenData, tokenData.athlete);
    window.location.href = '/';
  } catch (e) {
    window.location.href = '/?error=auth_failed';
  }
}

// ============================================
// EXPORT — même interface que l'ancien Dashboard
// ============================================
window.Dashboard = {
  init:                  initDashboard,
  syncStravaActivities,
  showActivityOnMap,
  switchTab,
  showScreen,
  showNotification,
  loginWithStrava,
  logout,
  handleOAuthCallback
};
