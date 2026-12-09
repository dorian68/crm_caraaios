type Bounds = [[number, number], [number, number]];

export const MAP_TERRITORIES = {
  "971": {
    name: "Guadeloupe",
    bounds: [[-61.86, 15.78], [-60.95, 16.55]] as Bounds,
    navigationBounds: [[-62.8, 14.3], [-59.9, 18.2]] as Bounds,
    mapExtent: "-62.2,15.52,-60.62,16.78",
    communesUrl: "/data/guad-communes.geojson",
    minZoom: 8,
  },
  "972": {
    name: "Martinique",
    bounds: [[-61.25, 14.37], [-60.78, 14.91]] as Bounds,
    navigationBounds: [[-62, 13.75], [-60.1, 15.55]] as Bounds,
    mapExtent: "-61.4,14.2,-60.65,15",
    communesUrl: "/data/martinique-communes.geojson",
    minZoom: 8,
  },
  "973": {
    name: "Guyane française",
    bounds: [[-54.68, 2.1], [-51.55, 5.85]] as Bounds,
    navigationBounds: [[-57, 0], [-49, 8]] as Bounds,
    mapExtent: "-55,2,-51.4,6",
    communesUrl: "/data/guyane-communes.geojson",
    minZoom: 6,
  },
} as const;

export type MapDepartment = keyof typeof MAP_TERRITORIES;
export type TerritoryCoverage = {
  department: MapDepartment;
  establishmentCount: number;
  geolocatedCount: number;
  communes: string[];
};

export function mapDepartment(value: string | null | undefined): MapDepartment | undefined {
  return value === "971" || value === "972" || value === "973" ? value : undefined;
}

export function departmentFromLocation(communeCode?: string | null, postalCode?: string | null) {
  return mapDepartment(communeCode?.slice(0, 3)) ?? mapDepartment(postalCode?.slice(0, 3));
}
