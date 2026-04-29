// ============================================
// REAL WORLD RPG — RPG Engine
// ============================================
// XP, niveaux, classes, titres, vérification des quêtes
// Garde PolylineDecoder / TileGrid / PathProcessor de tile_engine.js

// ============================================
// SYSTÈME DE NIVEAUX
// XP cumulatif pour niveau N = N*(N-1)/2 * 100
// Niveau 1=0  2=100  5=1000  10=4500  20=19000
// ============================================
const LevelSystem = {
  xpForLevel(level) {
    return (level * (level - 1) / 2) * 100;
  },

  xpToNextLevel(level) {
    return level * 100;
  },

  levelFromXp(totalXp) {
    if (!totalXp || totalXp < 100) return 1;
    const n = Math.floor((1 + Math.sqrt(1 + 8 * totalXp / 100)) / 2);
    return Math.max(1, n);
  },

  progressInLevel(totalXp) {
    const level = this.levelFromXp(totalXp);
    const xpCurrent = this.xpForLevel(level);
    const xpNext    = this.xpForLevel(level + 1);
    const current   = totalXp - xpCurrent;
    const needed    = xpNext - xpCurrent;
    return {
      level,
      current,
      needed,
      percent: Math.min(100, Math.floor((current / needed) * 100))
    };
  }
};

// ============================================
// CLASSES & TITRES
// ============================================
const CLASS_DATA = {
  sprinter: {
    label: 'Rouleur',
    icon: '⚡',
    color: '#FF3B3B',
    colorDim: 'rgba(255,59,59,0.15)',
    colorGlow: 'rgba(255,59,59,0.35)',
    desc: 'Vitesse & Watts',
    titles: [
      { minLevel: 1,  title: 'Cyclosportif',       icon: '🚴' },
      { minLevel: 5,  title: 'Rouleur',            icon: '⚡' },
      { minLevel: 10, title: 'Sprinteur',          icon: '🔥' },
      { minLevel: 20, title: 'Puncheur Élite',     icon: '💥' },
      { minLevel: 35, title: 'Pistard Légendaire', icon: '⚡💥' }
    ]
  },
  grimpeur: {
    label: 'Grimpeur',
    icon: '⛰️',
    color: '#4488FF',
    colorDim: 'rgba(68,136,255,0.15)',
    colorGlow: 'rgba(68,136,255,0.35)',
    desc: 'Cols & Dénivelé',
    titles: [
      { minLevel: 1,  title: 'Cyclotouriste',       icon: '🥾' },
      { minLevel: 5,  title: 'Grimpeur de Cols',    icon: '⛰️' },
      { minLevel: 10, title: 'Roi de la Montagne',  icon: '👑' },
      { minLevel: 20, title: 'Baroudeur des Cimes', icon: '🦅' },
      { minLevel: 35, title: 'Forçat de la Route',  icon: '🌋' }
    ]
  },
  explorateur: {
    label: 'Explorateur',
    icon: '🗺️',
    color: '#22C55E',
    colorDim: 'rgba(34,197,94,0.15)',
    colorGlow: 'rgba(34,197,94,0.35)',
    desc: 'Routes & Territoires',
    titles: [
      { minLevel: 1,  title: 'Flâneur',       icon: '🗺️' },
      { minLevel: 5,  title: 'Cyclo-Touriste', icon: '🌍' },
      { minLevel: 10, title: 'Baroudeur',      icon: '🧭' },
      { minLevel: 20, title: 'Cartographe',    icon: '⚔️' },
      { minLevel: 35, title: 'Conquistador',   icon: '🌟' }
    ]
  }
};

const RARITY_DATA = {
  common:    { label: 'Commun',    color: '#778899', glow: 'rgba(119,136,153,0.3)' },
  rare:      { label: 'Rare',      color: '#4488FF', glow: 'rgba(68,136,255,0.3)' },
  epic:      { label: 'Épique',    color: '#AA44FF', glow: 'rgba(170,68,255,0.3)' },
  legendary: { label: 'Légendaire',color: '#FFB800', glow: 'rgba(255,184,0,0.4)'  }
};

function getClassTitle(cls, classLevel) {
  const data = CLASS_DATA[cls];
  if (!data) return { title: 'Aventurier', icon: '⚔️' };
  let result = data.titles[0];
  for (const t of data.titles) {
    if (classLevel >= t.minLevel) result = t;
  }
  return result;
}

function getDominantClass(xpS, xpG, xpE) {
  if (xpS >= xpG && xpS >= xpE) return 'sprinter';
  if (xpG >= xpE) return 'grimpeur';
  return 'explorateur';
}

// ============================================
// CALCUL XP PAR ACTIVITÉ
// ============================================
const XPEngine = {
  calculate(activity, newTilesCount = 0) {
    const distKm   = (activity.distance || 0) / 1000;
    const elevM    = activity.total_elevation_gain || 0;
    const timeSec  = activity.moving_time || 0;
    const speedMs  = activity.average_speed || 0;
    const speedKmh = speedMs * 3.6;
    const sport    = (activity.sport_type || '').toLowerCase();
    const isRide   = sport.includes('ride') || sport.includes('bike') || sport.includes('cycling');

    // XP de base (toutes activités vélo)
    // ~10 XP pour 20km plat, ~50 XP pour 100km, ~100 XP pour 100km+1000mD+
    let xpBase = Math.floor(distKm * 0.5 + elevM * 0.15 + timeSec / 60 * 0.4);
    xpBase = Math.max(xpBase, 5);

    // XP Rouleur (vitesse moyenne vélo)
    // Bonus à partir de 25 km/h, forte progression après 30 et 35 km/h
    let xpSprinter = 0;
    if (isRide && speedKmh >= 20 && distKm >= 5) {
      const bonus = speedKmh - 20; // km/h au-dessus du seuil
      xpSprinter = Math.floor(distKm * bonus * 0.6);
      if (speedKmh >= 30) xpSprinter = Math.floor(xpSprinter * 1.5);
      if (speedKmh >= 35) xpSprinter = Math.floor(xpSprinter * 2.0);
    }

    // XP Grimpeur (dénivelé vélo — seuils plus hauts qu'à pied)
    let xpGrimpeur = 0;
    if (elevM > 0) {
      xpGrimpeur = Math.floor(elevM / 10);           // 1 XP / 10m D+
      if (elevM >= 500)  xpGrimpeur = Math.floor(xpGrimpeur * 1.5);
      if (elevM >= 1000) xpGrimpeur = Math.floor(xpGrimpeur * 2.0);
      if (elevM >= 2000) xpGrimpeur = Math.floor(xpGrimpeur * 2.5);
      if (elevM >= 3000) xpGrimpeur = Math.floor(xpGrimpeur * 3.0);
    }

    // XP Explorateur (nouvelles zones découvertes)
    let xpExplorateur = 0;
    if (newTilesCount > 0) {
      xpExplorateur = newTilesCount * 20;
      if (newTilesCount >= 10) xpExplorateur = Math.floor(xpExplorateur * 1.3);
      if (newTilesCount >= 50) xpExplorateur = Math.floor(xpExplorateur * 1.5);
    }

    return {
      xp_base:        xpBase,
      xp_sprinter:    xpSprinter,
      xp_grimpeur:    xpGrimpeur,
      xp_explorateur: xpExplorateur,
      total:          xpBase + xpSprinter + xpGrimpeur + xpExplorateur
    };
  }
};

// ============================================
// VÉRIFICATION DES QUÊTES (PER-ACTIVITY)
// ============================================
const QuestEngine = {
  // Vérifie si une activité valide une quête quotidienne/épique/légendaire
  checkActivity(quest, activity, newTilesCount = 0) {
    const c        = quest.conditions || {};
    const distM    = activity.distance || 0;
    const elevM    = activity.total_elevation_gain || 0;
    const timeSec  = activity.moving_time || 0;
    const distKm   = distM / 1000;
    const speedMs  = activity.average_speed || 0;
    const speedKmh = speedMs * 3.6;
    const sport    = activity.sport_type || '';

    if (c.sport_types && c.sport_types.length > 0) {
      if (!c.sport_types.includes(sport)) return false;
    }
    if (c.distance_min     && distM        < c.distance_min)     return false;
    if (c.elevation_min    && elevM        < c.elevation_min)    return false;
    if (c.new_tiles_min    && newTilesCount < c.new_tiles_min)   return false;
    if (c.duration_min_sec && timeSec      < c.duration_min_sec) return false;
    // Vitesse minimale en km/h (vélo)
    if (c.speed_min_kmh    && speedKmh     < c.speed_min_kmh)   return false;
    // Compatibilité ascendante avec les conditions de pace
    if (c.pace_max_secperkm && distKm > 0) {
      if ((timeSec / distKm) > c.pace_max_secperkm) return false;
    }
    return true;
  },

  // Met à jour la progression d'une quête hebdomadaire
  updateWeeklyProgress(quest, progress, activity, newTilesCount = 0) {
    const c        = quest.conditions || {};
    const distM    = activity.distance || 0;
    const elevM    = activity.total_elevation_gain || 0;
    const timeSec  = activity.moving_time || 0;
    const distKm   = distM / 1000;
    const speedMs  = activity.average_speed || 0;
    const speedKmh = speedMs * 3.6;
    const sport    = (activity.sport_type || '').toLowerCase();
    const isRide   = sport.includes('ride') || sport.includes('bike') || sport.includes('cycling');
    const updated  = { ...progress };

    if (c.total_elevation_min !== undefined) {
      updated.total_elevation = (updated.total_elevation || 0) + elevM;
    }
    if (c.total_new_tiles_min !== undefined) {
      updated.total_new_tiles = (updated.total_new_tiles || 0) + newTilesCount;
    }
    // Compteur de sorties vélo rapides
    if (c.rides_count_min !== undefined) {
      const speedOk = !c.speed_min_kmh || speedKmh >= c.speed_min_kmh;
      if (isRide && speedOk) {
        updated.rides_count = (updated.rides_count || 0) + 1;
      }
    }
    if (c.total_distance_min !== undefined) {
      const speedOk = !c.speed_min_kmh || speedKmh >= c.speed_min_kmh;
      if (isRide && speedOk) {
        updated.total_distance = (updated.total_distance || 0) + distM;
      }
    }
    return updated;
  },

  // Vérifie si la progression hebdomadaire est complète
  isWeeklyComplete(quest, progress) {
    const c = quest.conditions || {};
    if (c.total_elevation_min && (progress.total_elevation || 0) < c.total_elevation_min) return false;
    if (c.total_new_tiles_min && (progress.total_new_tiles || 0) < c.total_new_tiles_min) return false;
    if (c.rides_count_min     && (progress.rides_count     || 0) < c.rides_count_min)     return false;
    if (c.total_distance_min  && (progress.total_distance  || 0) < c.total_distance_min)  return false;
    return true;
  },

  // Retourne le % de progression d'une quête hebdomadaire
  weeklyPercent(quest, progress) {
    const c = quest.conditions || {};
    const values = [];
    if (c.total_elevation_min) values.push((progress.total_elevation || 0) / c.total_elevation_min);
    if (c.total_new_tiles_min) values.push((progress.total_new_tiles || 0) / c.total_new_tiles_min);
    if (c.rides_count_min)     values.push((progress.rides_count     || 0) / c.rides_count_min);
    if (c.total_distance_min)  values.push((progress.total_distance  || 0) / c.total_distance_min);
    if (values.length === 0) return 100;
    return Math.min(100, Math.floor(values.reduce((s, v) => s + v, 0) / values.length * 100));
  },

  // Texte de progression pour affichage
  weeklyProgressText(quest, progress) {
    const c = quest.conditions || {};
    const lines = [];
    if (c.total_elevation_min) {
      lines.push(`${Math.round(progress.total_elevation || 0)} / ${c.total_elevation_min} m D+`);
    }
    if (c.total_new_tiles_min) {
      lines.push(`${progress.total_new_tiles || 0} / ${c.total_new_tiles_min} zones`);
    }
    if (c.rides_count_min) {
      lines.push(`${progress.rides_count || 0} / ${c.rides_count_min} sorties`);
    }
    if (c.total_distance_min) {
      const cur = Math.round((progress.total_distance || 0) / 1000);
      lines.push(`${cur} / ${Math.round(c.total_distance_min / 1000)} km`);
    }
    return lines.join(' · ');
  }
};

// ============================================
// ASSIGNATION DES QUÊTES
// ============================================
const QuestAssigner = {
  getWeekStart() {
    const now = new Date();
    const day  = now.getDay();
    const diff = now.getDate() - day + (day === 0 ? -6 : 1);
    const mon  = new Date(now);
    mon.setDate(diff);
    mon.setHours(0, 0, 0, 0);
    return mon;
  },

  getTodayStart() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  },

  dailyExpiry() {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  },

  weeklyExpiry() {
    const weekStart = this.getWeekStart();
    weekStart.setDate(weekStart.getDate() + 7);
    return weekStart.toISOString();
  },

  pickRandom(quests, cls, type) {
    const pool = quests.filter(q =>
      q.quest_type === type && q.class === cls && q.is_active
    );
    if (pool.length === 0) return null;
    return pool[Math.floor(Math.random() * pool.length)];
  },

  // Vérifie quelles classes ont déjà une quête active d'un type donné
  coveredClasses(activeQuests, type) {
    const today     = this.getTodayStart();
    const weekStart = this.getWeekStart();
    const covered   = new Set();

    for (const pq of activeQuests) {
      if (pq.status !== 'active') continue;
      const quest = pq.quest;
      if (!quest || quest.quest_type !== type) continue;

      const assignedAt = new Date(pq.assigned_at);
      if (type === 'daily'  && assignedAt < today)     continue;
      if (type === 'weekly' && assignedAt < weekStart)  continue;

      covered.add(quest.class);
    }
    return covered;
  }
};

// ============================================
// FORMATAGE POUR L'UI
// ============================================
const RPGFormat = {
  xpGain(xp) {
    const parts = [];
    if (xp.xp_base > 0)        parts.push(`+${xp.xp_base} base`);
    if (xp.xp_sprinter > 0)    parts.push(`+${xp.xp_sprinter} ⚡`);
    if (xp.xp_grimpeur > 0)    parts.push(`+${xp.xp_grimpeur} ⛰️`);
    if (xp.xp_explorateur > 0) parts.push(`+${xp.xp_explorateur} 🗺️`);
    return parts.join(' · ') || '+0 XP';
  },

  questConditions(quest) {
    const c = quest.conditions || {};
    const parts = [];
    if (c.distance_min)     parts.push(`${c.distance_min / 1000} km`);
    if (c.elevation_min)    parts.push(`${c.elevation_min} m D+`);
    if (c.new_tiles_min)    parts.push(`${c.new_tiles_min} nouvelles zones`);
    if (c.duration_min_sec) parts.push(`${Math.round(c.duration_min_sec / 60)} min`);
    if (c.pace_max_secperkm) {
      const min = Math.floor(c.pace_max_secperkm / 60);
      const sec = c.pace_max_secperkm % 60;
      parts.push(`allure < ${min}:${String(sec).padStart(2, '0')}/km`);
    }
    return parts.join(' · ');
  },

  timeLeft(expiresAt) {
    if (!expiresAt) return null;
    const diff = new Date(expiresAt) - new Date();
    if (diff <= 0) return 'Expirée';
    const h = Math.floor(diff / 3600000);
    const m = Math.floor((diff % 3600000) / 60000);
    if (h >= 24) return `${Math.floor(h / 24)}j ${h % 24}h`;
    if (h > 0)   return `${h}h ${m}min`;
    return `${m} min`;
  }
};

// ============================================
// EXPORT
// ============================================
window.RPGEngine = {
  LevelSystem,
  CLASS_DATA,
  RARITY_DATA,
  getClassTitle,
  getDominantClass,
  XPEngine,
  QuestEngine,
  QuestAssigner,
  RPGFormat
};
