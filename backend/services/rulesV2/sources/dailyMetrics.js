'use strict';

// Called only with identifiers and expressions defined by the source adapters.
// All report dates and portfolio selection enter SQL as bound parameters.
function dailyMetrics({ prefix, facts, totals, ratios = {} }) {
  const fields = {};
  const measures = [
    ...Object.entries(totals).map(([name, metric]) => [name, metric.label]),
    ...Object.entries(ratios).map(([name, metric]) => [name, metric.label])
  ];
  const projections = [];
  const pivot = [];

  for (const [name, label] of measures) {
    const key = prefix + name;
    fields[key] = { type: 'number', label, compareWith: [key + 'Previous'] };
    fields[key + 'Previous'] = { type: 'number', label: label + ', previous period', compareWith: [key] };
    fields[key + 'ChangePct'] = { type: 'number', label: label + ', change from previous period (%)' };
    pivot.push(
      `MAX(CASE WHEN currentPeriod = 1 THEN [${name}] END) AS [${key}]`,
      `MAX(CASE WHEN currentPeriod = 0 THEN [${name}] END) AS [${key}Previous]`
    );
    const current = `w.[${key}]`;
    const previous = `w.[${key}Previous]`;
    projections.push(current, previous,
      `ROUND(100.0 * (${current} - ${previous}) / NULLIF(ABS(${previous}), 0), 6) AS [${key}ChangePct]`);
  }

  fields[prefix + 'ObservedDays'] = { type: 'number', label: 'Reported days in current period' };
  fields[prefix + 'PreviousObservedDays'] = { type: 'number', label: 'Reported days in previous period' };
  fields[prefix + 'LatestDate'] = { type: 'text', label: 'Latest report date in current period (YYYY-MM-DD)' };

  // A duplicate day, absent day or NULL metric invalidates the total. A raw
  // decimal that cannot survive the rules engine's Number representation
  // also stays unknown instead of crossing a threshold after rounding.
  const totalsSql = Object.keys(totals).map(name => {
    const sum = `SUM(CONVERT(decimal(38,10), [${name}]))`;
    const number = `CONVERT(float, ${sum})`;
    return `CASE WHEN COUNT_BIG(*) = COUNT_BIG(DISTINCT reportDate)
        AND COUNT_BIG(*) = (CASE WHEN currentPeriod = 1 THEN DATEDIFF(day, @startDate, @endDate) ELSE DATEDIFF(day, @previousStartDate, @previousEndDate) END) + 1
        AND COUNT_BIG([${name}]) = COUNT_BIG(*)
        AND TRY_CONVERT(decimal(38,10), ${number}) = ${sum}
      THEN ${number} END AS [${name}]`;
  });

  const computed = Object.entries(ratios).map(([name, { numerator, denominator, factor }]) =>
    `CASE WHEN [${denominator}] > 0 THEN ROUND(${factor}.0 * [${numerator}] / NULLIF([${denominator}], 0), 6) END AS [${name}]`);

  const query = `
, metricKeys AS (
  SELECT DISTINCT sellerId, UPPER(LTRIM(RTRIM(asin))) AS asin FROM eligible
  WHERE NULLIF(LTRIM(RTRIM(asin)), '') IS NOT NULL
)
${facts}
, metricPeriods AS (
  SELECT sellerId, asin, CASE WHEN reportDate >= @startDate THEN 1 ELSE 0 END AS currentPeriod,
    reportDate, ${Object.keys(totals).map(name => `[${name}]`).join(', ')}
  FROM metricFacts
), metricSums AS (
  SELECT sellerId, asin, currentPeriod, COUNT(DISTINCT reportDate) AS observedDays, MAX(reportDate) AS latestDate,
    ${totalsSql.join(',\n    ')}
  FROM metricPeriods
  GROUP BY sellerId, asin, currentPeriod
), metricValues AS (
  SELECT *${computed.length ? ', ' + computed.join(',\n    ') : ''} FROM metricSums
), metricWindows AS (
  SELECT sellerId, asin,
    MAX(CASE WHEN currentPeriod = 1 THEN observedDays END) AS observedDays,
    MAX(CASE WHEN currentPeriod = 0 THEN observedDays END) AS previousObservedDays,
    MAX(CASE WHEN currentPeriod = 1 THEN latestDate END) AS latestDate,
    ${pivot.join(',\n    ')}
  FROM metricValues
  GROUP BY sellerId, asin
)
SELECT e.catalogId, w.observedDays AS [${prefix}ObservedDays],
  w.previousObservedDays AS [${prefix}PreviousObservedDays],
  CONVERT(char(10), w.latestDate, 23) AS [${prefix}LatestDate],
  ${projections.join(',\n  ')}
FROM eligible e
JOIN metricWindows w ON w.sellerId = e.sellerId AND w.asin = UPPER(LTRIM(RTRIM(e.asin)))`;
  return { fields, query };
}

module.exports = { dailyMetrics };
