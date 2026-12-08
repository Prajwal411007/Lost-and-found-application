/**
 * Centralized configuration for the Lost & Found matching engine (Part A2).
 * All weights, thresholds, and pre-filter bounds live here.
 */
export const MATCH_CONFIG = {
  // Minimum weighted total score (0-100) required to persist a match suggestion
  MIN_SCORE_THRESHOLD: 45,
  MEDIUM_CONFIDENCE_THRESHOLD: 55,
  HIGH_CONFIDENCE_THRESHOLD: 75,

  // Candidate pre-filtering limits (Part A1)
  CANDIDATE_LIMIT: 50,
  BOUNDING_BOX_RADIUS_KM: 50,
  DATE_WINDOW_DAYS: 30,

  // Factor weights when both items have perceptual image hashes (must sum to 100)
  WEIGHTS_WITH_IMAGE: {
    text: 25,
    category: 20,
    distance: 25,
    date: 10,
    attributes: 10,
    image: 10,
  },

  // Factor weights when image hashes are absent (must sum to 100)
  WEIGHTS_NO_IMAGE: {
    text: 30,
    category: 25,
    distance: 25,
    date: 15,
    attributes: 5,
    image: 0,
  },

  // Recency & proximity boost applied to fresh nearby matches (Part B3)
  RECENCY_PROXIMITY_BOOST: {
    maxHoursSinceReport: 48,
    maxDistanceKm: 5,
    bonusPoints: 3,
  },
} as const;
