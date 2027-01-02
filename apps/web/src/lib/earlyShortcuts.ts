import {
  LIBRARY_SEARCH_ATTRIBUTE,
  NEW_NOTE_COMPOSER_ATTRIBUTE,
} from "./keyboardShortcuts";

/**
 * The page shows its keys (N on the first card) before the app is there to
 * hear them. An N pressed then was lost, and the note typed after it ran as
 * shortcuts: K picked a card, E archived it. Until `libraryShortcuts` listens,
 * this inline script puts the cursor in the box or the search field the server
 * drew, which hand what is typed in them to the app.
 *
 * A page without that box (Favorites, Tags, a folder) has nowhere to write yet:
 * what follows N is kept in `data-early-note`, and `libraryShortcuts` opens the
 * note with it. Escape, or a key pressed anywhere but the page, lets it go.
 * After 15 seconds the page may never be live, so keys are the page's again.
 */
export const EARLY_SHORTCUTS = `(()=>{const boxes={n:"[${NEW_NOTE_COMPOSER_ATTRIBUTE}] :is(textarea,button)","/":"[${LIBRARY_SEARCH_ATTRIBUTE}]"};const kept=document.documentElement.dataset;let until=0;const press=(e)=>{if("shortcutsReady"in kept){removeEventListener("keydown",press,true);return}if("earlyNote"in kept&&(e.target!==document.body||e.key==="Escape")){delete kept.earlyNote;return}if("earlyNote"in kept&&Date.now()<until){if(e.ctrlKey||e.metaKey||e.isComposing)return;const text=e.key==="Enter"?"\\n":e.key;if(text.length>1&&text!=="Backspace")return;e.preventDefault();e.stopImmediatePropagation();if(!e.repeat)kept.earlyNote=text==="Backspace"?kept.earlyNote.slice(0,-1):kept.earlyNote+text;return}if(e.altKey||e.ctrlKey||e.metaKey||e.isComposing||e.repeat||e.target.closest?.("input,textarea,select,[contenteditable]"))return;const key=e.key.toLowerCase();if(e.shiftKey&&key!==e.key.toUpperCase())return;const selector=Object.hasOwn(boxes,key)&&boxes[key];const box=selector&&[...document.querySelectorAll(selector)].find((node)=>node.getClientRects().length>0);if(!box&&(key!=="n"||e.target!==document.body))return;e.preventDefault();e.stopImmediatePropagation();if(!box){kept.earlyNote??="";until=Date.now()+15000}else if(box.tagName==="BUTTON")box.click();else{box.focus({preventScroll:true});if(box.tagName==="INPUT")box.select()}};addEventListener("keydown",press,true)})()`;
