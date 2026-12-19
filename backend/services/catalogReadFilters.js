'use strict';
const security = require('./sellerSecurity');
const identity = require('./catalogIdentity');
const { featuredOfferWinSql } = require('../utils/buyBoxUtils');
const supplied = value => value !== null && value !== undefined && value !== '';
const invalid = field => security.invalid('Invalid catalog filter: ' + field + '.');
function pageSpec(page = 1, limit = 50, maximum = 1000) {
  const number = (value, field, upper=1000000) => {
    if ((typeof value !== 'number' && typeof value !== 'string') || !/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > upper) throw invalid(field);
    return Number(value);
  };
  return { page: number(page, 'page'), limit: Math.min(number(limit, 'limit', 100000), maximum) };
}
const ranges = {
  Price: ['CurrentPrice', 9999999999999999, 2], BSR: ['BSR', 2147483647, 0],
  LQS: ['LQS', 100, 2], Rating: ['Rating', 5, 2], ReviewCount: ['ReviewCount', 2147483647, 0],
  ImagesCount: ['ImagesCount', 2147483647, 0], BulletPoints: ['BulletPoints', 2147483647, 0],
  TitleScore: ['TitleScore', 100, 2], BulletScore: ['BulletScore', 100, 2],
  ImageScore: ['ImageScore', 100, 2], DescriptionScore: ['DescriptionScore', 100, 2]
};
const text = (value, field, max = 255) => {
  if (typeof value !== 'string' || value.length > max || /[\x00-\x1f\x7f]/.test(value)) throw invalid(field);
  return value.trim();
};
const like = value => '%' + value.replace(/[\[%_]/g, c => '[' + c + ']') + '%';
const boolean = (value, field) => {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  throw invalid(field);
};
function date(value, field) {
  // Browser filters supply date-only calendar values (an ISO time from old
  // callers is accepted only when its date segment is a valid calendar day).
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) throw invalid(field);
  const day = value.slice(0, 10), parsed = new Date(day+'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== day) throw invalid(field);
  return day;
}
function filter(request, sql, filters = {}) {
  let where = '';
  const exact = (field, column, transform = v => v) => {
    if (!supplied(filters[field])) return;
    request.input(field, sql.NVarChar, transform(text(filters[field], field)));
    where += ' AND ' + column + '=@'+field;
  };
  const contains = (field, column, max = 255) => {
    if (!supplied(filters[field])) return;
    request.input(field, sql.NVarChar, like(text(filters[field], field, max)));
    where += ' AND '+column+' LIKE @'+field;
  };
  exact('status','a.Status');
  if (!supplied(filters.status)) where += " AND (a.Status IS NULL OR a.Status != 'Archived')";
  exact('category','a.Category'); exact('brand','s.Name'); exact('scrapeStatus','a.ScrapeStatus');
  exact('bsrTrend','a.BsrTrend'); exact('ratingTrend','a.RatingTrend');
  exact('parentAsin',identity.parentKey(),v=>v.toUpperCase());
  contains('sku','a.Sku'); contains('manufacturer','a.Manufacturer');
  if (supplied(filters.search)) {
    request.input('search',sql.NVarChar,like(text(filters.search,'search',200)));
    where+=' AND (a.AsinCode LIKE @search OR a.Title LIKE @search OR a.Sku LIKE @search OR a.ParentAsin LIKE @search OR a.Brand LIKE @search)';
  }
  for (const [name,[column,max,scale]] of Object.entries(ranges)) {
    const values = {};
    for (const bound of ['min','max']) {
      const field=bound+name,value=filters[field];
      if (!supplied(value)) continue;
      if ((typeof value!=='number'&&typeof value!=='string') || !/^\d+(?:\.\d+)?$/.test(String(value)) || !Number.isFinite(Number(value)) || Number(value)>max || (scale===0&&!Number.isInteger(Number(value)))) throw invalid(field);
      values[bound]=Number(value);
      request.input(field,scale===0?sql.Int:sql.Decimal(18,scale),values[bound]);
      where+=' AND a.'+column+(bound==='min'?' >= @':' <= @')+field;
    }
    if(values.min!==undefined&&values.max!==undefined&&values.min>values.max)throw invalid(name+' range');
  }
  for(const [field,column] of [['hasAplus','a.HasAplus'],['priceDispute','a.PriceDispute'],['ads','a.Ads']]){
    if(!supplied(filters[field]))continue;
    const value=boolean(filters[field],field);
    request.input(field,sql.Bit,value);
    where+=' AND '+(value||field==='hasAplus'?column+'=@'+field:'('+column+'=@'+field+' OR '+column+' IS NULL)');
  }
  if(supplied(filters.buyBoxWin)){
    const value=boolean(filters.buyBoxWin,'buyBoxWin');
    where+=' AND '+featuredOfferWinSql('a',{hasMerchantId:true})+' = '+(value?1:0);
  }
  if(supplied(filters.hasVideo))where+=boolean(filters.hasVideo,'hasVideo')?' AND a.VideoCount > 0':' AND (a.VideoCount=0 OR a.VideoCount IS NULL)';
  if(supplied(filters.hasDeal))where+=boolean(filters.hasDeal,'hasDeal')?" AND a.DealBadge IS NOT NULL AND a.DealBadge <> '' AND a.DealBadge <> 'No deal found'":" AND (a.DealBadge IS NULL OR a.DealBadge='' OR a.DealBadge='No deal found')";
  if(supplied(filters.availabilityStatus)){
    const value=text(filters.availabilityStatus,'availabilityStatus');
    const out="(LOWER(a.AvailabilityStatus) LIKE '%out of stock%' OR LOWER(a.AvailabilityStatus) LIKE '%outofstock%' OR LOWER(a.AvailabilityStatus) LIKE '%out_of_stock%' OR LOWER(a.AvailabilityStatus) LIKE '%unavailable%' OR LOWER(a.AvailabilityStatus) LIKE '%not available%' OR LOWER(a.AvailabilityStatus) LIKE '%sold out%' OR LOWER(a.AvailabilityStatus) LIKE '%notify me%' OR LOWER(a.AvailabilityStatus) LIKE '%temporarily%')";
    const available="(LOWER(a.AvailabilityStatus) LIKE '%in stock%' OR LOWER(a.AvailabilityStatus) LIKE '%instock%' OR LOWER(a.AvailabilityStatus) LIKE '%add to bag%' OR LOWER(a.AvailabilityStatus) LIKE '%add to cart%' OR LOWER(a.AvailabilityStatus)='available')";
    if(value==='In Stock')where+=' AND '+available+' AND NOT '+out;
    else if(value==='Out of Stock')where+=' AND '+out;
    else exact('availabilityStatus','a.AvailabilityStatus');
  }
  if(supplied(filters.dealAccessType)){
    if(filters.dealAccessType==='ALL')where+=" AND NULLIF(a.DealAccessType,'') IS NOT NULL";
    else exact('dealAccessType','a.DealAccessType');
  }
  // Match whole JSON values, not substrings ("Sale" must not match "Wholesale").
  const selected=filters.selectedTags ?? filters.tags;
  const tags=Array.isArray(selected)?[...selected]:supplied(selected)?String(selected).split(','):[];
  if(supplied(filters.tag))tags.push(filters.tag);
  if(tags.length>30)throw invalid('tags');
  for(const [index,tag] of [...new Set(tags)].entries()){
    const name='catalogTag'+index;
    request.input(name,sql.NVarChar,text(tag,'tag',100));
    where+=` AND EXISTS (SELECT 1 FROM OPENJSON(CASE WHEN ISJSON(a.Tags)=1 THEN a.Tags ELSE '[]' END) jt WHERE jt.value COLLATE DATABASE_DEFAULT=@${name})`;
  }
  if(supplied(filters.subBsrCategory)){
    request.input('subBsrCategory',sql.NVarChar,text(filters.subBsrCategory,'subBsrCategory'));
    where+=" AND EXISTS (SELECT 1 FROM OPENJSON(CASE WHEN ISJSON(a.SubBsrCategories)=1 THEN a.SubBsrCategories ELSE '[]' END) jc WHERE jc.value COLLATE DATABASE_DEFAULT=@subBsrCategory)";
  }
  const start=supplied(filters.minReleaseDate)?date(filters.minReleaseDate,'minReleaseDate'):null;
  const end=supplied(filters.maxReleaseDate)?date(filters.maxReleaseDate,'maxReleaseDate'):null;
  if(start&&end&&start>end)throw invalid('release date range');
  if(start){request.input('minReleaseDate',sql.Date,start);where+=' AND a.ReleaseDate >= @minReleaseDate';}
  if(end){request.input('maxReleaseDate',sql.Date,end);where+=' AND a.ReleaseDate < DATEADD(day,1,@maxReleaseDate)';}
  if(supplied(filters.ageFilter)){
    const ages={'30':[0,30],'60':[30,60],'90':[60,90],'180':[90,180],'365':[180,365],'365+':[365,null]};
    const age=Object.hasOwn(ages,filters.ageFilter)?ages[filters.ageFilter]:null;if(!age)throw invalid('ageFilter');
    if(age[0])where+=` AND a.ReleaseDate < DATEADD(day,-${age[0]},dbo.GetEnvDate())`;
    if(age[1])where+=` AND a.ReleaseDate >= DATEADD(day,-${age[1]},dbo.GetEnvDate())`;
  }
  return where;
}
module.exports={filter,pageSpec};
