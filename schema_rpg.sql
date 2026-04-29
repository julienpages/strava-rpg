-- ============================================
-- REAL WORLD RPG — Supabase Schema
-- A exécuter dans l'éditeur SQL de Supabase
-- Compatible avec le schema strava_conquest existant
-- ============================================

-- ============================================
-- 1. MODIFIER LA TABLE ACTIVITIES
--    Ajouter les colonnes XP RPG
-- ============================================
ALTER TABLE activities
  ADD COLUMN IF NOT EXISTS xp_base          INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS xp_sprinter      INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS xp_grimpeur      INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS xp_explorateur   INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS new_tiles_count  INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rpg_processed    BOOLEAN DEFAULT FALSE;

-- ============================================
-- 2. PROFIL RPG PAR JOUEUR
-- ============================================
CREATE TABLE IF NOT EXISTS player_rpg (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE UNIQUE,

  -- XP global (base XP de toutes les activités)
  total_xp        INTEGER DEFAULT 0,
  level           INTEGER DEFAULT 1,

  -- XP indépendants par classe
  xp_sprinter     INTEGER DEFAULT 0,
  xp_grimpeur     INTEGER DEFAULT 0,
  xp_explorateur  INTEGER DEFAULT 0,

  -- Niveaux de classe (recalculés)
  level_sprinter    INTEGER DEFAULT 1,
  level_grimpeur    INTEGER DEFAULT 1,
  level_explorateur INTEGER DEFAULT 1,

  -- Classe dominante (la plus développée)
  dominant_class TEXT DEFAULT 'explorateur'
    CHECK (dominant_class IN ('sprinter', 'grimpeur', 'explorateur')),

  quests_completed    INTEGER DEFAULT 0,
  activities_processed INTEGER DEFAULT 0,

  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================
-- 3. DÉFINITIONS DES QUÊTES
-- ============================================
CREATE TABLE IF NOT EXISTS quests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  slug        TEXT UNIQUE NOT NULL,
  title       TEXT NOT NULL,
  description TEXT NOT NULL,
  lore        TEXT,          -- texte narratif RPG affiché dans l'UI

  class TEXT NOT NULL DEFAULT 'any'
    CHECK (class IN ('sprinter', 'grimpeur', 'explorateur', 'any')),

  quest_type TEXT NOT NULL
    CHECK (quest_type IN ('daily', 'weekly', 'epic', 'legendary')),

  -- Conditions de complétion (JSONB flexible)
  -- Clés per-activité : distance_min, elevation_min, pace_max_secperkm,
  --                     new_tiles_min, duration_min_sec, sport_types (array)
  -- Clés cumulatives  : total_elevation_min, total_new_tiles_min,
  --                     runs_count_min, total_distance_min
  conditions JSONB NOT NULL DEFAULT '{}',

  xp_reward       INTEGER NOT NULL DEFAULT 50,
  rarity TEXT DEFAULT 'common'
    CHECK (rarity IN ('common', 'rare', 'epic', 'legendary')),

  duration_hours  INTEGER,   -- NULL = pas d'expiration
  icon            TEXT DEFAULT '⚔️',
  is_active       BOOLEAN DEFAULT TRUE,

  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================
-- 4. QUÊTES ASSIGNÉES AUX JOUEURS
-- ============================================
CREATE TABLE IF NOT EXISTS player_quests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id   UUID NOT NULL REFERENCES users(id)      ON DELETE CASCADE,
  quest_id  UUID NOT NULL REFERENCES quests(id)     ON DELETE CASCADE,
  activity_id UUID REFERENCES activities(id)        ON DELETE SET NULL,

  status TEXT DEFAULT 'active'
    CHECK (status IN ('active', 'completed', 'expired')),

  -- Progression cumulative pour les quêtes hebdomadaires
  progress JSONB DEFAULT '{}',

  assigned_at  TIMESTAMPTZ DEFAULT NOW(),
  expires_at   TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  xp_awarded   INTEGER DEFAULT 0
);

-- ============================================
-- 5. JOURNAL XP
-- ============================================
CREATE TABLE IF NOT EXISTS xp_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  activity_id UUID REFERENCES activities(id) ON DELETE SET NULL,
  quest_id    UUID REFERENCES quests(id)     ON DELETE SET NULL,

  xp_base        INTEGER DEFAULT 0,
  xp_sprinter    INTEGER DEFAULT 0,
  xp_grimpeur    INTEGER DEFAULT 0,
  xp_explorateur INTEGER DEFAULT 0,
  total_xp       INTEGER NOT NULL,

  event_type  TEXT NOT NULL,  -- 'activity', 'quest', 'bonus'
  description TEXT,

  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================
-- 6. INDEXES
-- ============================================
CREATE INDEX IF NOT EXISTS idx_player_rpg_user      ON player_rpg(user_id);
CREATE INDEX IF NOT EXISTS idx_player_rpg_rank      ON player_rpg(total_xp DESC);
CREATE INDEX IF NOT EXISTS idx_player_rpg_class     ON player_rpg(dominant_class, total_xp DESC);
CREATE INDEX IF NOT EXISTS idx_quests_type          ON quests(quest_type, class) WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_pquests_user_status  ON player_quests(user_id, status);
CREATE INDEX IF NOT EXISTS idx_pquests_active       ON player_quests(user_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_xp_events_user       ON xp_events(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activities_rpg       ON activities(user_id, rpg_processed);

-- ============================================
-- 7. ROW LEVEL SECURITY
-- ============================================
ALTER TABLE player_rpg    ENABLE ROW LEVEL SECURITY;
ALTER TABLE player_quests ENABLE ROW LEVEL SECURITY;
ALTER TABLE xp_events     ENABLE ROW LEVEL SECURITY;
ALTER TABLE quests        ENABLE ROW LEVEL SECURITY;

-- player_rpg : lecture publique (classement), écriture propre
CREATE POLICY "rpg_public_read"  ON player_rpg FOR SELECT USING (true);
CREATE POLICY "rpg_own_insert"   ON player_rpg FOR INSERT WITH CHECK (user_id = auth.uid());
CREATE POLICY "rpg_own_update"   ON player_rpg FOR UPDATE USING (user_id = auth.uid());

-- player_quests : accès propre uniquement
CREATE POLICY "pq_own_select" ON player_quests FOR SELECT USING (user_id = auth.uid());
CREATE POLICY "pq_own_insert" ON player_quests FOR INSERT WITH CHECK (user_id = auth.uid());
CREATE POLICY "pq_own_update" ON player_quests FOR UPDATE USING (user_id = auth.uid());

-- xp_events : accès propre uniquement
CREATE POLICY "xp_own_select" ON xp_events FOR SELECT USING (user_id = auth.uid());
CREATE POLICY "xp_own_insert" ON xp_events FOR INSERT WITH CHECK (user_id = auth.uid());

-- quests : lecture publique (les joueurs voient les définitions)
CREATE POLICY "quests_public_read" ON quests FOR SELECT USING (true);

-- ============================================
-- 8. FONCTIONS SQL
-- ============================================

-- Calcule le niveau depuis le XP total
-- Formule : XP cumulatif pour atteindre le niveau N = N*(N-1)/2 * 100
-- Niveau 1 = 0 XP | 2 = 100 | 5 = 1 000 | 10 = 4 500 | 20 = 19 000
CREATE OR REPLACE FUNCTION rpg_level_from_xp(p_xp INTEGER)
RETURNS INTEGER LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v INTEGER := 1;
BEGIN
  IF p_xp IS NULL OR p_xp < 100 THEN RETURN 1; END IF;
  WHILE (v * (v - 1) / 2 * 100) <= p_xp LOOP
    v := v + 1;
  END LOOP;
  RETURN v - 1;
END;
$$;

-- Ajoute du XP à un joueur et recalcule tout
CREATE OR REPLACE FUNCTION rpg_add_xp(
  p_user_id      UUID,
  p_xp_base      INTEGER,
  p_xp_sprinter  INTEGER,
  p_xp_grimpeur  INTEGER,
  p_xp_explorateur INTEGER
) RETURNS player_rpg LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v player_rpg;
BEGIN
  -- Créer ou mettre à jour le profil
  INSERT INTO player_rpg (user_id, total_xp, xp_sprinter, xp_grimpeur, xp_explorateur)
  VALUES (p_user_id, p_xp_base, p_xp_sprinter, p_xp_grimpeur, p_xp_explorateur)
  ON CONFLICT (user_id) DO UPDATE SET
    total_xp         = player_rpg.total_xp         + p_xp_base,
    xp_sprinter      = player_rpg.xp_sprinter      + p_xp_sprinter,
    xp_grimpeur      = player_rpg.xp_grimpeur      + p_xp_grimpeur,
    xp_explorateur   = player_rpg.xp_explorateur   + p_xp_explorateur,
    activities_processed = player_rpg.activities_processed + 1,
    updated_at       = NOW();

  -- Recalculer niveaux et classe dominante
  UPDATE player_rpg SET
    level              = rpg_level_from_xp(total_xp),
    level_sprinter     = rpg_level_from_xp(xp_sprinter),
    level_grimpeur     = rpg_level_from_xp(xp_grimpeur),
    level_explorateur  = rpg_level_from_xp(xp_explorateur),
    dominant_class     = CASE
      WHEN xp_sprinter >= xp_grimpeur AND xp_sprinter >= xp_explorateur THEN 'sprinter'
      WHEN xp_grimpeur >= xp_explorateur                                  THEN 'grimpeur'
      ELSE 'explorateur'
    END
  WHERE user_id = p_user_id
  RETURNING * INTO v;

  RETURN v;
END;
$$;

-- Classement RPG global
CREATE OR REPLACE FUNCTION rpg_leaderboard(p_limit INTEGER DEFAULT 20)
RETURNS TABLE(
  user_id          UUID,
  username         TEXT,
  avatar_url       TEXT,
  city             TEXT,
  total_xp         INTEGER,
  level            INTEGER,
  dominant_class   TEXT,
  quests_completed INTEGER
) LANGUAGE sql STABLE AS $$
  SELECT
    r.user_id, u.username, u.avatar_url, u.city,
    r.total_xp, r.level, r.dominant_class, r.quests_completed
  FROM player_rpg r
  JOIN users u ON u.id = r.user_id
  ORDER BY r.total_xp DESC
  LIMIT p_limit;
$$;

-- ============================================
-- 9. QUÊTES VÉLO — DONNÉES DE BASE
-- sport_types vélo : Ride, VirtualRide, MountainBikeRide, GravelRide, EBikeRide
-- speed_min_kmh : vitesse moyenne minimale en km/h
-- ============================================

INSERT INTO quests
  (slug, title, description, lore, class, quest_type, conditions, xp_reward, rarity, duration_hours, icon)
VALUES

-- ===== QUOTIDIENNES — Rouleur (vitesse) =====
('daily_ride_25kmh',
 'Sortie Rapide',
 'Roule plus de 20 km à une moyenne supérieure à 25 km/h',
 'Le chrono tourne. Les jambes brûlent. La route t''appartient.',
 'sprinter', 'daily',
 '{"distance_min":20000,"speed_min_kmh":25,"sport_types":["Ride","VirtualRide","GravelRide","MountainBikeRide"]}',
 60, 'common', 24, '⚡'),

('daily_ride_30kmh',
 'Bloc de Vitesse',
 'Roule plus de 15 km à une moyenne supérieure à 30 km/h',
 'Trente km/h de moyenne. C''est là que ça commence à ressembler à du vélo.',
 'sprinter', 'daily',
 '{"distance_min":15000,"speed_min_kmh":30,"sport_types":["Ride","VirtualRide","GravelRide"]}',
 90, 'rare', 24, '🔥'),

('daily_ride_50km_fast',
 'La Cinquantaine Rapide',
 'Roule 50 km ou plus à une moyenne supérieure à 28 km/h',
 'Cinquante kilomètres sans relâcher. Ton groupe t''attend — fais-les souffrir.',
 'sprinter', 'daily',
 '{"distance_min":50000,"speed_min_kmh":28,"sport_types":["Ride","VirtualRide","GravelRide"]}',
 130, 'rare', 24, '💥'),

-- ===== QUOTIDIENNES — Grimpeur =====
('daily_climb_200m',
 'La Montée du Jour',
 'Accumule au moins 200 m de dénivelé positif',
 'Là où la route monte, le grimpeur s''élève. Un pédalier à la fois.',
 'grimpeur', 'daily',
 '{"elevation_min":200,"sport_types":["Ride","MountainBikeRide","GravelRide","EBikeRide"]}',
 60, 'common', 24, '⛰️'),

('daily_climb_500m',
 'Le Col du Jour',
 'Accumule 500 m de dénivelé positif en une seule sortie',
 'Cinq cents mètres. La selle brûle, les poumons réclament grâce.',
 'grimpeur', 'daily',
 '{"elevation_min":500,"sport_types":["Ride","MountainBikeRide","GravelRide","EBikeRide"]}',
 100, 'rare', 24, '🏔️'),

('daily_climb_1000m',
 'La Grande Boucle',
 'Accumule 1 000 m de D+ en une seule sortie',
 'Mille mètres de verticalité. Les grimpeurs naissent ici.',
 'grimpeur', 'daily',
 '{"elevation_min":1000,"sport_types":["Ride","MountainBikeRide","GravelRide","EBikeRide"]}',
 160, 'epic', 24, '🦅'),

-- ===== QUOTIDIENNES — Explorateur =====
('daily_explore_3tiles',
 'Nouvelles Routes',
 'Découvre au moins 3 nouvelles zones à vélo',
 'Chaque route inconnue est une promesse. Tiens-la.',
 'explorateur', 'daily',
 '{"new_tiles_min":3}',
 60, 'common', 24, '🗺️'),

('daily_explore_5tiles',
 'Terra Incognita',
 'Découvre 5 nouvelles zones ou plus en une sortie',
 'Certains roulent en boucle. Toi, tu cartographies.',
 'explorateur', 'daily',
 '{"new_tiles_min":5}',
 90, 'rare', 24, '🌍'),

('daily_explore_10tiles',
 'Grand Baroudeur',
 'Découvre 10 nouvelles zones ou plus en une sortie',
 'Dix zones nouvelles. La carte s''agrandit à chaque coup de pédale.',
 'explorateur', 'daily',
 '{"new_tiles_min":10}',
 140, 'rare', 24, '🧭'),

-- ===== QUOTIDIENNES — Any =====
('daily_30km',
 'Sortie du Jour',
 'Fais une sortie de plus de 30 km',
 'Trente kilomètres. Pas de négociation. Enfile le cuissard.',
 'any', 'daily',
 '{"distance_min":30000,"sport_types":["Ride","VirtualRide","MountainBikeRide","GravelRide","EBikeRide"]}',
 70, 'common', 24, '🚴'),

('daily_1h30',
 'L''Heure et Demie',
 'Roule pendant plus de 90 minutes',
 'Quatre-vingt-dix minutes en selle. Le temps de trouver son rythme et de l''imposer.',
 'any', 'daily',
 '{"duration_min_sec":5400,"sport_types":["Ride","VirtualRide","MountainBikeRide","GravelRide","EBikeRide"]}',
 80, 'common', 24, '⏱️'),

-- ===== HEBDOMADAIRES — Rouleur =====
('weekly_rides_3fast',
 'Semaine Explosive',
 'Fais 3 sorties rapides (moyenne > 25 km/h) dans la semaine',
 'La régularité forge les champions. Trois fois rapide, c''est une habitude.',
 'sprinter', 'weekly',
 '{"rides_count_min":3,"speed_min_kmh":25,"sport_types":["Ride","VirtualRide","GravelRide"]}',
 280, 'rare', 168, '⚡'),

('weekly_ride_150km_fast',
 'Les Jambes de Feu',
 'Cumule 150 km à plus de 28 km/h de moyenne sur la semaine',
 'Cent cinquante kilomètres à bonne allure. Tu n''es pas là pour te promener.',
 'sprinter', 'weekly',
 '{"total_distance_min":150000,"speed_min_kmh":28,"sport_types":["Ride","VirtualRide","GravelRide"]}',
 500, 'epic', 168, '🔥'),

-- ===== HEBDOMADAIRES — Grimpeur =====
('weekly_climb_1000m',
 'Les Cols de la Semaine',
 'Cumule 1 000 m de D+ dans la semaine',
 'Mille mètres. La semaine est une étape de montagne.',
 'grimpeur', 'weekly',
 '{"total_elevation_min":1000}',
 280, 'rare', 168, '⛰️'),

('weekly_climb_3000m',
 'Roi de la Montagne',
 'Cumule 3 000 m de D+ dans la semaine',
 'Trois mille mètres de grimpée hebdomadaire. On t''appellera le Roi de la Montagne.',
 'grimpeur', 'weekly',
 '{"total_elevation_min":3000}',
 700, 'epic', 168, '👑'),

-- ===== HEBDOMADAIRES — Explorateur =====
('weekly_explore_15tiles',
 'Cartographe',
 'Découvre 15 nouvelles zones dans la semaine',
 'Ta carte s''agrandit. Le territoire devient tien.',
 'explorateur', 'weekly',
 '{"total_new_tiles_min":15}',
 280, 'rare', 168, '🗺️'),

('weekly_explore_40tiles',
 'Maître des Territoires',
 'Découvre 40 nouvelles zones dans la semaine',
 'Quarante zones nouvelles. Tu n''es plus un cycliste. Tu es un conquérant.',
 'explorateur', 'weekly',
 '{"total_new_tiles_min":40}',
 750, 'epic', 168, '🌍'),

-- ===== ÉPIQUES (une seule sortie) =====
('epic_century',
 'La Centurion',
 'Roule 100 km en une seule sortie',
 'Cent kilomètres. Le rite de passage du cycliste sérieux.',
 'any', 'epic',
 '{"distance_min":100000,"sport_types":["Ride","VirtualRide","GravelRide","MountainBikeRide"]}',
 600, 'epic', NULL, '🏅'),

('epic_climb_2000m',
 'La Face Nord',
 'Accumule 2 000 m de D+ en une seule sortie',
 'Deux mille mètres de dénivelé. Les montagnes respectent les obstinés.',
 'grimpeur', 'epic',
 '{"elevation_min":2000,"sport_types":["Ride","MountainBikeRide","GravelRide","EBikeRide"]}',
 800, 'epic', NULL, '🏔️'),

('epic_ride_35kmh',
 'La Roue Libre Interdite',
 'Roule 50 km à une moyenne supérieure à 35 km/h',
 'Trente-cinq de moyenne sur 50 km. On n''est plus en balade.',
 'sprinter', 'epic',
 '{"distance_min":50000,"speed_min_kmh":35,"sport_types":["Ride","VirtualRide"]}',
 900, 'epic', NULL, '💥'),

('epic_50tiles',
 'Ambassadeur des Routes',
 'Découvre 50 nouvelles zones en une seule sortie',
 'Cinquante zones nouvelles. Une région entière cartographiée.',
 'explorateur', 'epic',
 '{"new_tiles_min":50}',
 800, 'epic', NULL, '🌆'),

('epic_gravel_80km',
 'Le Gravel King',
 'Roule 80 km en tout-terrain (Gravel ou VTT)',
 'Les routes goudronnées, c''est pour les autres. Toi, tu aimes la résistance.',
 'explorateur', 'epic',
 '{"distance_min":80000,"sport_types":["GravelRide","MountainBikeRide"]}',
 700, 'epic', NULL, '🪨'),

('epic_3h_ride',
 'L''Endurant',
 'Reste en selle plus de 3 heures consécutives',
 'Trois heures de vélo. Le moment où le corps s''efface et où l''esprit conduit.',
 'any', 'epic',
 '{"duration_min_sec":10800,"sport_types":["Ride","GravelRide","MountainBikeRide"]}',
 650, 'epic', NULL, '🔱'),

-- ===== LÉGENDAIRES =====
('legendary_grand_fond',
 'Le Grand Fond',
 'Roule 200 km en une seule sortie',
 'Deux cents kilomètres. Une journée entière sur la selle. Une légende se forge.',
 'any', 'legendary',
 '{"distance_min":200000,"sport_types":["Ride","GravelRide"]}',
 3000, 'legendary', NULL, '🏆'),

('legendary_haute_montagne',
 'L''Alpiniste',
 'Accumule 3 000 m de D+ en une seule sortie',
 'Trois mille mètres de grimpée en une sortie. Même les cols te saluent.',
 'grimpeur', 'legendary',
 '{"elevation_min":3000,"sport_types":["Ride","MountainBikeRide","GravelRide","EBikeRide"]}',
 4000, 'legendary', NULL, '🌋'),

('legendary_classique',
 'La Classique',
 'Roule 150 km à une moyenne supérieure à 30 km/h',
 'Cent cinquante kilomètres à 30 de moyenne. Une classique professionnelle. Pour de vrai.',
 'sprinter', 'legendary',
 '{"distance_min":150000,"speed_min_kmh":30,"sport_types":["Ride","VirtualRide"]}',
 5000, 'legendary', NULL, '⚡'),

('legendary_100tiles',
 'Conquistador',
 'Découvre 100 nouvelles zones en une seule sortie',
 'Un conquistador ne s''arrête pas. Il conquiert. Route après route.',
 'explorateur', 'legendary',
 '{"new_tiles_min":100}',
 2500, 'legendary', NULL, '⚔️'),

('legendary_ultra_gravel',
 'L''Ultra-Gravel',
 'Roule 150 km en tout-terrain avec 2 000 m de D+',
 'Gravel, boue, cols, vent. Cent cinquante kilomètres de chaos maîtrisé.',
 'grimpeur', 'legendary',
 '{"distance_min":150000,"elevation_min":2000,"sport_types":["GravelRide","MountainBikeRide"]}',
 6000, 'legendary', NULL, '🦅')

ON CONFLICT (slug) DO NOTHING;
