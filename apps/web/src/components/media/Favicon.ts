import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Globe } from "vadivam";
import { Icon } from "@/components/ui/Icon";

/** The icon at `src`, or a globe when there is none or it fails to load. */
export const Favicon = Html.component({
  name: "Favicon",
  props: Schema.Struct({
    class: Schema.String,
    src: Schema.NullOr(Schema.String),
  }),
  model: Schema.NullOr(Schema.String),
  message: Schema.TaggedStruct("Failed", { src: Schema.String }),
}).make({
  init: () => null,
  update: (_, { src }) => src,
  view: (h, failed) => {
    const { class: className, src } = h.props;
    return src && src !== failed
      ? h.img
          .attrs({
            alt: "",
            decoding: "async",
            height: "14",
            loading: "lazy",
            src,
            width: "14",
          })
          .class("favicon", className)
          .on("error", { _tag: "Failed", src })
      : Icon(h, Globe, {
          class: `favicon-fallback ${className}`,
        });
  },
});
