import { A11Y_STORAGE_KEY } from "./prefs";

/**
 * סקריפט inline שרץ סינכרונית ב-<head> לפני הציור הראשון: מחיל את העדפות הנגישות על <html>
 * כדי למנוע הבהוב ושגיאת hydration (ראו node_modules/next/dist/docs/01-app/02-guides/preventing-flash-before-hydration.md).
 * הלוגיקה משקפת את parseStored/resolveState/stateToAttributes ב-prefs.ts; הבדיקה ב-prefs.test.ts מאמתת שהן זהות.
 */
export const A11Y_BOOT_SCRIPT = `(function(){try{var d=document.documentElement,s={};try{s=JSON.parse(localStorage.getItem(${JSON.stringify(A11Y_STORAGE_KEY)})||"{}")}catch(e){}
if(!s||typeof s!=="object"||Array.isArray(s))s={};
var m=function(q){try{return !!(window.matchMedia&&window.matchMedia(q).matches)}catch(e){return false}};
var t=[100,110,125,150,175,200].indexOf(s.text)>-1?s.text:100;
var c=typeof s.contrast==="boolean"?s.contrast:m("(prefers-contrast: more)");
var o=typeof s.motion==="boolean"?s.motion:m("(prefers-reduced-motion: reduce)");
if(t!==100)d.setAttribute("data-a11y-text",String(t));
if(c)d.setAttribute("data-a11y-contrast","high");
if(s.links===true)d.setAttribute("data-a11y-links","on");
if(s.focus===true)d.setAttribute("data-a11y-focus","strong");
if(o)d.setAttribute("data-a11y-motion","reduce");
}catch(e){}})();`;
