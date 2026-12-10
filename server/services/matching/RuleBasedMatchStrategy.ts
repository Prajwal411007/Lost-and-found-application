import { MatchStrategy } from './MatchStrategy.js';
import { MatchResult, MatchScoreDimension } from '../../types/index.js';
import { computeTfIdfFromTokens, extractNormalizedTokens } from './textSimilarity.js';
import { evaluateImageHashSimilarity } from './imageHash.js';
import { evaluateAttributeSimilarity } from './attributeMatching.js';
import { MATCH_CONFIG } from './matchingConfig.js';

const DEG_TO_RAD = Math.PI / 180;

function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const sinDLat = Math.sin(dLat * 0.5);
  const sinDLon = Math.sin(dLon * 0.5);
  const a =
    sinDLat * sinDLat +
    Math.cos(lat1 * DEG_TO_RAD) * Math.cos(lat2 * DEG_TO_RAD) * sinDLon * sinDLon;
  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

export class RuleBasedMatchStrategy implements MatchStrategy {
  public readonly name = 'Smarter Hybrid TF-IDF & Visual Match Engine v2.1';

  public computeMatch(lostItem: any, foundItem: any): MatchResult {
    const breakdown: Record<string, MatchScoreDimension> = {};

    const hasImageComparison = Boolean(lostItem.image_phash && foundItem.image_phash);
    const weights = hasImageComparison
      ? MATCH_CONFIG.WEIGHTS_WITH_IMAGE
      : MATCH_CONFIG.WEIGHTS_NO_IMAGE;

    // 1. Cheap factor: Category Match
    let categoryScore = 0;
    let categoryExplanation = 'Category 0%: Different item categories';
    if (lostItem.category_id && foundItem.category_id && lostItem.category_id === foundItem.category_id) {
      categoryScore = 1.0;
      categoryExplanation = 'Category 100%: Exact category taxonomy match';
    }
    breakdown['category'] = {
      name: 'Category Match',
      weight: weights.category,
      score: categoryScore,
      explanation: categoryExplanation,
    };

    // 2. Cheap factor: Geographic Distance Proximity
    let geoScore = 0;
    let geoExplanation = 'Location 0%: No coordinates available';
    let distanceKm: number | null = null;

    if (
      lostItem.latitude != null &&
      lostItem.longitude != null &&
      foundItem.latitude != null &&
      foundItem.longitude != null
    ) {
      distanceKm = haversineDistance(
        lostItem.latitude,
        lostItem.longitude,
        foundItem.latitude,
        foundItem.longitude
      );

      if (distanceKm < 1.0) {
        geoScore = 1.0;
        geoExplanation = `Location 100%: Under 1 km apart (~${Math.round(distanceKm * 1000)}m)`;
      } else if (distanceKm < 5.0) {
        geoScore = 0.85;
        geoExplanation = `Location 85%: Within 5 km radius (${distanceKm.toFixed(1)} km)`;
      } else if (distanceKm < 25.0) {
        geoScore = 0.55;
        geoExplanation = `Location 55%: Within 25 km region (${distanceKm.toFixed(1)} km)`;
      } else if (distanceKm < 50.0) {
        geoScore = 0.30;
        geoExplanation = `Location 30%: Same metro area (${distanceKm.toFixed(1)} km)`;
      } else {
        geoScore = 0.05;
        geoExplanation = `Location 5%: Far apart (${distanceKm.toFixed(0)} km)`;
      }
    } else if (
      lostItem.location_city &&
      foundItem.location_city &&
      lostItem.location_city.trim().toLowerCase() === foundItem.location_city.trim().toLowerCase()
    ) {
      const lmLost = (lostItem.location_landmark || '').trim().toLowerCase();
      const lmFound = (foundItem.location_landmark || '').trim().toLowerCase();
      const hasLandmarkMatch = Boolean(
        lmLost && lmFound && (lmLost.includes(lmFound) || lmFound.includes(lmLost))
      );
      geoScore = hasLandmarkMatch ? 0.80 : 0.65;
      geoExplanation = hasLandmarkMatch
        ? `Location 80%: Same city (${lostItem.location_city.trim()}) and nearby landmark`
        : `Location 65%: Both reported in ${lostItem.location_city.trim()} (city match)`;
    } else if (
      lostItem.location_country &&
      foundItem.location_country &&
      lostItem.location_country.trim().toLowerCase() === foundItem.location_country.trim().toLowerCase()
    ) {
      geoScore = 0.20;
      geoExplanation = `Location 20%: Same country (${lostItem.location_country.trim()})`;
    }

    breakdown['distance'] = {
      name: 'Geographic Distance',
      weight: weights.distance,
      score: geoScore,
      explanation: geoExplanation,
    };

    // 3. Cheap factor: Date Proximity
    let dateScore = 0;
    let dateExplanation = 'Date: Not specified';
    let absDiffDays: number | null = null;

    if (lostItem.date_occurred && foundItem.date_occurred) {
      const lostDate = Date.parse(lostItem.date_occurred);
      const foundDate = Date.parse(foundItem.date_occurred);
      const diffDays = Math.round((foundDate - lostDate) / 86400000);
      absDiffDays = Math.abs(diffDays);

      if (diffDays >= 0 && diffDays <= 2) {
        dateScore = 1.0;
        dateExplanation = diffDays === 0
          ? 'Date 100%: Reported on the exact same date'
          : `Date 100%: Found ${diffDays} day(s) after being lost`;
      } else if (diffDays > 2 && diffDays <= 7) {
        dateScore = 0.85;
        dateExplanation = `Date 85%: Found ${diffDays} days after being lost`;
      } else if (diffDays > 7 && diffDays <= 21) {
        dateScore = 0.55;
        dateExplanation = `Date 55%: Found ${diffDays} days after being lost`;
      } else if (diffDays < 0 && diffDays >= -1) {
        dateScore = 0.70;
        dateExplanation = 'Date 70%: Aligns within 24h timezone window';
      } else {
        dateScore = 0.15;
        dateExplanation = 'Date 15%: Significant date interval (>3 weeks)';
      }
    }

    breakdown['date_proximity'] = {
      name: 'Date Proximity',
      weight: weights.date,
      score: dateScore,
      explanation: dateExplanation,
    };

    // 4. Cheap factor: Item Attributes & Category-Specific Smart Fields
    const attrResult = evaluateAttributeSimilarity(
      lostItem.attributes || {},
      foundItem.attributes || {},
      lostItem.smart_fields || {},
      foundItem.smart_fields || {}
    );
    const attrPercent = Math.round(attrResult.score * 100);
    breakdown['attributes'] = {
      name: 'Item Attributes',
      weight: weights.attributes,
      score: attrResult.score,
      explanation: `Attributes ${attrPercent}%: ${attrResult.explanation}`,
    };

    // 5. Image Perceptual Hash Similarity (cheap 64-bit XOR popcount)
    let imageScore = 0;
    if (hasImageComparison) {
      const imageResult = evaluateImageHashSimilarity(
        lostItem.image_phash,
        foundItem.image_phash
      );
      imageScore = imageResult.score;
      const imgPercent = Math.round(imageScore * 100);
      breakdown['image_similarity'] = {
        name: 'Visual Photo Similarity',
        weight: weights.image,
        score: imageScore,
        explanation: `Image ${imgPercent}%: ${imageResult.explanation}`,
      };
    }

    // Calculate cheap non-text weighted subtotal before expensive text similarity
    const cheapWeightedSubtotal =
      weights.category * categoryScore +
      weights.distance * geoScore +
      weights.date * dateScore +
      weights.attributes * attrResult.score +
      weights.image * imageScore;

    // Early-exit pruning: if even 100% text similarity cannot reach minimum band, skip text parsing
    const maxReachableScore = cheapWeightedSubtotal + weights.text + MATCH_CONFIG.RECENCY_PROXIMITY_BOOST.bonusPoints;
    let textSimilarityScore = 0;

    if (maxReachableScore < MATCH_CONFIG.MIN_SCORE_THRESHOLD) {
      breakdown['text_similarity'] = {
        name: 'Text & Concept Similarity',
        weight: weights.text,
        score: 0,
        explanation: 'Text 0%: Skipped (non-text factors below minimum match band)',
      };
    } else {
      // Use precomputed normalized_tokens when available to avoid re-parsing text
      const lostTokens: string[] =
        Array.isArray(lostItem.normalized_tokens) && lostItem.normalized_tokens.length > 0
          ? lostItem.normalized_tokens
          : extractNormalizedTokens(`${lostItem.title || ''} ${lostItem.description || ''}`);

      const foundTokens: string[] =
        Array.isArray(foundItem.normalized_tokens) && foundItem.normalized_tokens.length > 0
          ? foundItem.normalized_tokens
          : extractNormalizedTokens(`${foundItem.title || ''} ${foundItem.description || ''}`);

      const textResult = computeTfIdfFromTokens(lostTokens, foundTokens);
      textSimilarityScore = textResult.similarity;
      const textPercent = Math.round(textSimilarityScore * 100);
      const keywordNote =
        textResult.matchedKeywords.length > 0
          ? ` (matched: ${textResult.matchedKeywords.slice(0, 3).join(', ')})`
          : '';

      breakdown['text_similarity'] = {
        name: 'Text & Concept Similarity',
        weight: weights.text,
        score: textSimilarityScore,
        explanation: `Text ${textPercent}%: TF-IDF cosine similarity with stemming and synonyms${keywordNote}`,
      };
    }

    let totalScore = cheapWeightedSubtotal + weights.text * textSimilarityScore;

    // Part B3: Boost fresh, nearby pairs to raise return rate
    if (
      distanceKm !== null &&
      distanceKm <= MATCH_CONFIG.RECENCY_PROXIMITY_BOOST.maxDistanceKm &&
      absDiffDays !== null &&
      absDiffDays <= 2 &&
      totalScore >= MATCH_CONFIG.MIN_SCORE_THRESHOLD
    ) {
      totalScore += MATCH_CONFIG.RECENCY_PROXIMITY_BOOST.bonusPoints;
    }

    totalScore = Math.min(100, Math.round(totalScore * 10) / 10);

    let tier: 'High' | 'Medium' | 'Low' = 'Low';
    if (totalScore >= MATCH_CONFIG.HIGH_CONFIDENCE_THRESHOLD) tier = 'High';
    else if (totalScore >= MATCH_CONFIG.MEDIUM_CONFIDENCE_THRESHOLD) tier = 'Medium';

    return {
      totalScore,
      tier,
      breakdown,
    };
  }
}
