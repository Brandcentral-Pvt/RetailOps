'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const contracts=require('../services/tasks/canonicalContracts');const {processGuide}=require('../services/tasks/amazonProcessGuide');
test('all 14 canonical profiles have typed, source-referenced, unapproved draft activities',()=>{
 const profiles=contracts.profiles();assert.equal(profiles.length,14);
 for(const profile of profiles){const guide=processGuide(profile.profileKey);assert.ok(guide.activities.length>=3);assert.ok(guide.sources.length);assert.ok(guide.boundary.length>20);for(const source of guide.sources)assert.match(source.url,/^https:\/\/(?:developer-docs\.amazon\.com|sell\.amazon\.com|sellercentral\.amazon\.in|advertising\.amazon\.com)\//);
 const definition={schemaVersion:1,profileKey:profile.profileKey,name:profile.name||guide.title,description:guide.boundary,priority:profile.sourcePriority,source:null,policy:Object.fromEntries(contracts.POLICY_SECTIONS.map(key=>[key,null])),activities:guide.activities};
 assert.doesNotThrow(()=>contracts.definition(definition),profile.profileKey);assert.equal(contracts.readiness(definition).policyComplete,false,profile.profileKey);
 const next=processGuide(profile.profileKey);guide.activities[0].title='mutation';assert.notEqual(next.activities[0].title,'mutation');}
});
test('unknown profiles do not silently receive a generic process',()=>assert.throws(()=>processGuide('unknown')));
