// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 CanBot
'use strict';
// Cat level edits. Stored base levels are zero-based (level 1 = base 0).
//
// A cat climbs one level at a time. Under its cap it takes a normal level-up; at the cap, a cat of rarity above
// Normal whose level is in its catseye range climbs with a catseye (counted in catsCatseyesUsed and in the cap record)
// up to its catseye maximum. The cap is the unit's original maximum plus the cat's cap record (catsMaxUpgrade.base),
// which is rebuilt from the user-rank gifts that raise this unit's limit.
//
// Strict upgrade (session setting) follows the SAVE more closely: only claimed rank gifts count, a cat held at its
// special level needs upgrade state 2 for a normal level-up, and catseye levels need user rank 1600 (re-read at every
// step, since levelling raises the rank). Without strict upgrade none of these restrict anything.
const {unlock}=require('./cats');
const settings=require('./settings');
const fail=(code,message,extra={})=>Object.assign(new Error(message),{code,...extra});
const setAt=(list,i,v)=>{if(Array.isArray(list)&&i>=0&&i<list.length)list[i]=v;};
const CATSEYE_RANK=1600;

// Rebuilds the cap record from the rank gifts whose rewards are this unit's limit ids (1000-1599 raise the base cap,
// 4000-4599 the plus cap). Units without limit data keep their record. Returns the base bonus for this edit.
function rebuildCapRecord(save,gd,id,strict){
  const record=save.data.catsMaxUpgrade[id],limitIds=gd.unitLimit()?.[id]??null;
  if(!limitIds)return record.base;
  record.base=0;record.plus=0;
  const gifts=gd.rankGifts(),claimed=save.data.userRankRewards;
  for(let r=0;r<claimed.length;r++){
    const gift=gifts&&r<gifts.length?gifts[r]:null;
    if(!gift||(strict&&!claimed[r]))continue;
    for(const [reward,amount] of gift.rewards){
      const hits=limitIds.filter(l=>l===reward).length;if(!hits)continue;
      if(reward>=1000&&reward<=1599)record.base+=amount*hits;
      else if(reward>=4000&&reward<=4599)record.plus+=amount*hits;
    }
  }
  return record.base;
}

// One cat's levelling for this edit. Creating it rebuilds the cap record.
function climber(save,gd,id){
  const cfg=settings.get(),strict=cfg.strictUpgrade;
  const unit=gd.unitBuy()?.[id]??null,record=save.data.catsMaxUpgrade[id],bonus=rebuildCapRecord(save,gd,id,strict);
  const up=save.data.catsUpgrade[id];
  const touch=()=>{if(cfg.unlockOnEdit)unlock(save,gd,id);};
  const inCatseyeRange=lv=>unit.rarity!==0&&lv>=unit.maxNoCatseye&&lv<unit.maxCatseye;

  // 'normal', 'catseye' or null for a cat at level lv (1-based) under the cap.
  function nextStep(lv,cap){
    if(lv<cap){
      const held=strict&&lv===unit.unknown22&&save.data.upgradeState<2;
      if(!held||inCatseyeRange(lv))return 'normal';
    }
    const rankOk=!strict||require('./collections').userRank(save)>=CATSEYE_RANK;
    if(unit.maxNoCatseye!==-1&&unit.maxNoCatseye<=cap&&inCatseyeRange(lv)&&rankOk)return 'catseye';
    return null;
  }
  function step(){
    if(!unit)return false;
    const kind=nextStep(up.base+1,Math.min(unit.originalMax[0]+bonus,unit.maxCatseye));
    if(!kind)return false;
    touch();up.base+=1;
    if(kind==='catseye'){setAt(save.data.catsCatseyesUsed,id,(save.data.catsCatseyesUsed[id]??0)+1);record.base+=1;}
    return true;
  }
  return {
    unit,strict,
    // Whether one more level-up would be taken (read only).
    canClimb(){return Boolean(unit)&&nextStep(up.base+1,Math.min(unit.originalMax[0]+bonus,unit.maxCatseye))!==null;},
    climbAll(){while(step());},
    climb(n){for(let i=0;i<n&&step();i++);},
    reset(){up.base=0;setAt(save.data.catsCatseyesUsed,id,0);},
    setPlus(plus){touch();up.plus=plus;},
    maxBase:()=>unit?unit.maxCatseye:90,
    maxPlus:()=>unit?unit.maxPlus:90,
  };
}

// CanBot's rule: keep the SAVE's own cap record unless the new level needs more under the cap formula.
function keepCapRecords(save,gd,ids,run){
  const snapshot=ids.map(id=>[id,save.data.catsMaxUpgrade[id].base,save.data.catsMaxUpgrade[id].plus]);
  try{return run();}
  finally{
    for(const [id,base,plus] of snapshot){
      const record=save.data.catsMaxUpgrade[id],row=gd.unitBuy()?.[id];
      if(!row){record.base=base;record.plus=plus;continue;}
      const up=save.data.catsUpgrade[id];
      record.base=up.base+1<=row.originalMax[0]+base?base:Math.max(base,record.base);
      record.plus=up.plus<=row.originalMax[1]+plus?plus:Math.max(plus,record.plus);
    }
  }
}
const unavailable=()=>fail('CAT_LEVEL_METADATA_UNAVAILABLE','Level data is unavailable.');
function climbers(save,gd,ids,{requireAll=false}={}){
  const cs=ids.map(id=>climber(save,gd,id));
  if(requireAll?cs.some(c=>!c.unit):cs.length&&cs.every(c=>!c.unit))throw requireAll?fail('CAT_LEVEL_METADATA','Level data is unavailable.'):unavailable();
  return cs;
}

function maxUpgrade(save,gd,ids){keepCapRecords(save,gd,ids,()=>climbers(save,gd,ids).forEach(c=>c.climbAll()));}
function upgradeBy(save,gd,ids,amount){
  if(!Number.isSafeInteger(amount)||amount<=0)throw fail('INVALID_INPUT','amount must be greater than 0.');
  keepCapRecords(save,gd,ids,()=>climbers(save,gd,ids).forEach(c=>c.climb(amount)));
}
// The level range a set-level edit on these cats may ask for: the highest maximum among them, since each cat stops at
// its own maximum (setLevel). The lowest maximum held every selected cat at 1+0 when one of them could not level up
// (GUI select-all, 2026-12-05). Used by the level metadata, so the range offered and the level applied agree.
function levelLimits(rows,ids){
  const entries=ids.map(id=>rows?.[id]);
  if(!entries.length||entries.some(r=>!r))return null;
  return {baseMax:Math.max(...entries.map(r=>r.maxCatseye)),plusMax:Math.max(...entries.map(r=>r.maxPlus))};
}
// Sets each cat to base+plus (up or down), stopping at its own maximum. keepPlus (GUI selections with the plus left
// empty): each cat keeps its own plus. A cat the account cannot take all the way (rank-reward cap, strict upgrade
// rules) goes as far as it can; it is only put back when that would be below where it was.
// Same rules as bcsfe_handler.py. It fails only when no selected cat ends up where it was asked to.
function setLevel(save,gd,ids,base,plus,{keepPlus=false}={}){
  keepCapRecords(save,gd,ids,()=>{
    const cs=climbers(save,gd,ids,{requireAll:true});
    if(!Number.isSafeInteger(base)||!Number.isSafeInteger(plus))throw fail('INVALID_INPUT','base and plus must be integers.');
    if(base<1)throw fail('INVALID_INPUT','Base level must be at least 1.');
    if(base>Math.max(...cs.map(c=>c.maxBase()))||plus>Math.max(...cs.map(c=>c.maxPlus())))throw fail('CAT_LEVEL_LIMIT','Level is above the limit.');
    let changed=0;
    cs.forEach((c,i)=>{
      const up=save.data.catsUpgrade[ids[i]],eyes=save.data.catsCatseyesUsed,original={base:up.base,plus:up.plus,eyes:Array.isArray(eyes)?eyes[ids[i]]:undefined};
      const b=Math.min(base,c.maxBase()),p=keepPlus?original.plus:Math.min(plus,c.maxPlus());
      if(b===original.base+1&&p===original.plus){changed++;return;} // already there: left untouched
      if(b!==original.base+1){c.reset();c.climb(b-1);}
      c.setPlus(p);
      // Held below where it was: put it back (a hold never lowers a cat).
      if(up.base<b-1&&up.base<original.base){up.base=original.base;up.plus=original.plus;if(original.eyes!==undefined)setAt(eyes,ids[i],original.eyes);}
      else changed++;
    });
    if(!changed)throw fail('CAT_LEVEL_UNREACHABLE','That level cannot be reached.');
  });
}
// Max base and plus: every cat must have catalog limits; each climbs as far as it can and takes the catalog plus, and
// the result must be the catalog maximum. Under strict upgrade "max" is as far as the SAVE's progress allows: plus up
// to the unit's original plus maximum and the claimed rank-reward bonus, and a cat may stop below the catalog maximum
// when no further level-up is possible. Returns those cats as [id, level, max].
function maxBasePlus(save,gd,ids){
  return keepCapRecords(save,gd,ids,()=>{
    const rows=gd.unitBuy();if(!rows)throw unavailable();
    const expected=ids.map(id=>{const row=rows[id];if(!row)throw unavailable();if(row.maxCatseye<1||row.maxPlus<0)throw fail('CAT_LEVEL_UNSUPPORTED','Unsupported level data.');return [row.maxCatseye-1,row.maxPlus];});
    const cs=ids.map(id=>climber(save,gd,id));
    const plusTarget=cs.map((c,i)=>{const max=expected[i][1];if(!c.strict)return max;const row=rows[ids[i]],up=save.data.catsUpgrade[ids[i]],record=save.data.catsMaxUpgrade[ids[i]];
      const cap=Number.isSafeInteger(row.originalMax?.[1])&&Number.isSafeInteger(record?.plus)?row.originalMax[1]+record.plus:max;return Math.max(Math.min(max,cap),Math.min(up.plus,max));});
    cs.forEach((c,i)=>{c.climbAll();c.setPlus(plusTarget[i]);});
    const held=[];
    cs.forEach((c,i)=>{const up=save.data.catsUpgrade[ids[i]];if(up.plus!==plusTarget[i])throw fail('CAT_LEVEL_BACKEND_FAILURE','Level did not reach the maximum.');
      if(up.base===expected[i][0])return;
      if(!c.strict||up.base>expected[i][0]||c.canClimb())throw fail('CAT_LEVEL_BACKEND_FAILURE','Level did not reach the maximum.');
      held.push([ids[i],up.base+1,expected[i][0]+1]);});
    return held;
  });
}

module.exports={maxUpgrade,upgradeBy,setLevel,levelLimits,maxBasePlus,climber};
