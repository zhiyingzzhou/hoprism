import { type Ref, useMemo } from "react";
import { useI18n } from "@/i18n";
import { countryName } from "@/lib/region";
import { type MapGeometry, mapProjection } from "./globe-geometry";
import worldLand from "./world-land.svg";

export function MapLayers({
  data,
  flat,
  labels,
  layerRef,
}: {
  data: MapGeometry;
  flat: boolean;
  labels: boolean;
  layerRef?: Ref<SVGGElement>;
}) {
  const { t, language } = useI18n();
  const projection = useMemo(() => (flat ? mapProjection() : null), [flat]);
  return (
    <g ref={layerRef}>
      {data.arcs.map(({ from, to, count, relay, line }) => (
        <path
          key={from + to}
          data-atlas-arc={flat ? "2d" : "3d"}
          data-from={from}
          data-to={to}
          data-relay={relay ? "true" : undefined}
          className="globe-arc"
          d={projection?.path(line) ?? ""}
        >
          <title>{t("visual.map.arcTitle", { from, to, count })}</title>
        </path>
      ))}
      {data.points.map(({ code, position, count, source, relay, destination }) => {
        const center = projection?.point(position);
        const kind = source
          ? destination
            ? "shared"
            : "source"
          : relay
            ? destination
              ? "shared"
              : "relay"
            : "destination";
        const roles = [
          source && t("visual.map.roleSource"),
          relay && t("visual.map.roleRelay"),
          destination && t("visual.map.roleDestination"),
        ].filter((role): role is string => Boolean(role));
        return (
          <g
            key={code}
            data-atlas-endpoint={kind}
            data-region={code}
            transform={center ? `translate(${center})` : undefined}
          >
            <title>
              {t("visual.map.regionTitle", {
                name: countryName(code, language),
                code,
                roles: roles.join(t("visual.map.roleSep")),
              })}
            </title>
            {source && <path className="globe-source" d="M0,-6.5 6.5,0 0,6.5 -6.5,0Z" />}
            {relay && (
              <path
                className="globe-relay"
                d="M0,-5.5 4.8,-2.75 4.8,2.75 0,5.5 -4.8,2.75 -4.8,-2.75Z"
              />
            )}
            {destination && (
              <circle
                className="globe-destination"
                r={source || relay ? 2.7 : Math.min(7, 3.35 + Math.log2(count + 1) * 0.27)}
              />
            )}
            {labels && (
              <text y="-10" textAnchor="middle" className="globe-map-label">
                {code}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

export function FlatMapSvg({
  landMask,
  regionCount,
  data,
  labels,
}: {
  landMask: string;
  regionCount: number;
  data: MapGeometry;
  labels: boolean;
}) {
  const { t } = useI18n();
  return (
    <svg
      role="img"
      aria-label={t("visual.map.flatAria", { count: regionCount })}
      viewBox="0 0 720 360"
      className="globe-flat"
    >
      <defs>
        <mask id={landMask} style={{ maskType: "alpha" }}>
          <image href={worldLand} width="720" height="360" />
        </mask>
      </defs>
      <rect className="globe-flat-land" width="720" height="360" mask={`url(#${landMask})`} />
      <MapLayers data={data} flat labels={labels} />
    </svg>
  );
}
