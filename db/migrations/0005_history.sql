-- Monthly OSM element counts per trade (ohsome / HeiGIT API) — the momentum
-- axis behind the categoryTrend tool. Momentum (first vs last) is computed at
-- query time; hackathon-scale rows need no rollup.
CREATE TABLE IF NOT EXISTS poi_history (
  city     TEXT NOT NULL,
  category TEXT NOT NULL,   -- our Overture category id
  month    DATE NOT NULL,
  count    INT8 NOT NULL,
  PRIMARY KEY (city, category, month)
);
