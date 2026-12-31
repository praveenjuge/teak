import { appActionKey } from "./appCommands";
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
 */
export const EARLY_SHORTCUTS = `(()=>{const boxes={${JSON.stringify(appActionKey("newNote"))}:"[${NEW_NOTE_COMPOSER_ATTRIBUTE}] :is(textarea,button)",${JSON.stringify(appActionKey("search"))}:"[${LIBRARY_SEARCH_ATTRIBUTE}]"};const press=(e)=>{if("shortcutsReady"in document.documentElement.dataset){removeEventListener("keydown",press,true);return}if(e.altKey||e.ctrlKey||e.metaKey||e.isComposing||e.repeat||e.target.closest?.("input,textarea,select,[contenteditable]"))return;const key=e.key.toLowerCase();if(e.shiftKey&&key!==e.key.toUpperCase())return;const selector=Object.hasOwn(boxes,key)&&boxes[key];const box=selector&&[...document.querySelectorAll(selector)].find((node)=>node.getClientRects().length>0);if(!box)return;e.preventDefault();e.stopImmediatePropagation();if(box.tagName==="BUTTON")box.click();else box.focus({preventScroll:true})};addEventListener("keydown",press,true)})()`;
