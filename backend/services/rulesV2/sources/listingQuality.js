'use strict';

const fields = {
  qualityScore: { type: 'number', label: 'Overall listing quality (0 to 100)' },
  qualityGrade: { type: 'enum', label: 'Overall listing quality grade', values: ['A', 'B', 'C', 'D'] },
  titleScore: { type: 'number', label: 'Title quality (0 to 100)' },
  bulletScore: { type: 'number', label: 'Bullet point quality (0 to 100)' },
  imageScore: { type: 'number', label: 'Image quality (0 to 100)' },
  descriptionScore: { type: 'number', label: 'Description quality (0 to 100)' },
};

// The legacy recalculation writes a 10-point LQS and resets all four components
// to zero. Only expose rows consistent with the complete 100-point analysis.
const query = `
  SELECT e.catalogId, a.LQS AS qualityScore, a.LQSGrade AS qualityGrade,
    a.TitleScore AS titleScore, a.BulletScore AS bulletScore,
    a.ImageScore AS imageScore, a.DescriptionScore AS descriptionScore
  FROM eligible e JOIN dbo.Asins a ON a.Id = e.catalogId AND a.SellerId = e.sellerId
  WHERE a.TitleScore BETWEEN 0 AND 100 AND a.BulletScore BETWEEN 0 AND 100
    AND a.ImageScore BETWEEN 0 AND 100 AND a.DescriptionScore BETWEEN 0 AND 100
    AND (a.TitleScore > 0 OR a.BulletScore > 0 OR a.ImageScore > 0 OR a.DescriptionScore > 0)
    -- Match the analyzer's floating-point weights and its rounding of positive scores.
    AND a.LQS = ROUND(a.TitleScore * 3.0E-1 + a.BulletScore * 2.5E-1
      + a.ImageScore * 2.5E-1 + a.DescriptionScore * 2.0E-1, 0)
    AND a.LQSGrade COLLATE Latin1_General_100_BIN2 = CASE WHEN a.LQS >= 80 THEN 'A' WHEN a.LQS >= 70 THEN 'B'
      WHEN a.LQS >= 50 THEN 'C' ELSE 'D' END`;

module.exports = {
  key: 'LISTING_QUALITY', label: 'Listing quality analysis',
  capabilities: ['asinmanager_view'], temporal: 'current', fields, query,
  description: 'Current stored 100-point listing analysis. The four component scores must support the overall score and grade. Missing, mixed-scale and all-zero placeholder analyses are unknown. No analysis-specific observation time is stored.',
};
