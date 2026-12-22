import type { CardType } from "@teak/shared/constants";
import {
  File,
  FileText,
  type IconNode,
  Image,
  Link,
  Palette,
  Quote,
  Video,
  Volume2,
} from "vadivam";

export const cardTypeIcons = {
  text: FileText,
  link: Link,
  image: Image,
  video: Video,
  audio: Volume2,
  document: File,
  palette: Palette,
  quote: Quote,
} satisfies Record<CardType, IconNode>;
