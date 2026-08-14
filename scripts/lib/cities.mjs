// Single source of truth for city bboxes (lon/lat) and Kontur country codes.
// The shell extractors carry the same bboxes in a case statement — keep in sync.
export const CITIES = {
  berlin: {
    bbox: { xmin: 13.088, ymin: 52.338, xmax: 13.761, ymax: 52.675 },
    country: "DE",
    center: { lon: 13.4, lat: 52.52 },
  },
  toronto: {
    bbox: { xmin: -79.639, ymin: 43.581, xmax: -79.115, ymax: 43.855 },
    country: "CA",
    center: { lon: -79.38, lat: 43.65 },
  },
  portland: {
    bbox: { xmin: -122.85, ymin: 45.42, xmax: -122.47, ymax: 45.65 },
    country: "US",
    center: { lon: -122.67, lat: 45.52 },
  },
  seattle: {
    bbox: { xmin: -122.44, ymin: 47.49, xmax: -122.22, ymax: 47.74 },
    country: "US",
    center: { lon: -122.33, lat: 47.61 },
  },
};

export function cityOrThrow(name) {
  const c = CITIES[name];
  if (!c) throw new Error(`unknown city: ${name} (have: ${Object.keys(CITIES).join(", ")})`);
  return c;
}

export function inBbox(bbox, lon, lat) {
  return lon >= bbox.xmin && lon <= bbox.xmax && lat >= bbox.ymin && lat <= bbox.ymax;
}
