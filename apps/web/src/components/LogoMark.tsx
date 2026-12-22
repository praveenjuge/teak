import type { SVGProps } from "react";
import { BrandSvg } from "./BrandSvg";
import { brandPaths } from "./brandPaths";
import { LOGO_PATHS, MARK_RED } from "./logoShapes";

interface LogoMarkProps extends Omit<SVGProps<SVGSVGElement>, "color"> {
  color?: string;
  title?: string;
}

export function LogoMark({
  width = 24,
  height = 24,
  color = MARK_RED,
  title,
  ...svgProps
}: LogoMarkProps) {
  return (
    <BrandSvg
      {...svgProps}
      fill={color}
      height={height}
      title={title}
      viewBox="0 0 500 500"
      width={width}
    >
      {brandPaths(LOGO_PATHS)}
    </BrandSvg>
  );
}
