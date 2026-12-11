// Mirrors backend DTOs (backend/app/models/*).
export type LatLng = { lat: number; lng: number };

export type TransitLine = {
  id: string;
  name: string;
  mode: 'metro' | 'ebus' | 'feeder' | 'women_only';
  operator: string;
  color: string;
  fare_pkr: number | null;
  hours: string | null;
  headway_min: number | null;
  verified: boolean;
  stations_complete: boolean;
  source_url: string | null;
  ref: string | null;
  stops_source: string | null;
  note: string | null;
  station_ids: string[];
  /** Road-following shape as [lat, lng] pairs; empty means draw straight between stops. */
  path: [number, number][];
  path_source: string | null;
};

export type Station = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  approximate: boolean;
  line_ids: string[];
};

export type Leg = {
  type: 'walk' | 'taxi' | 'ride';
  line_id: string | null;
  line_name: string | null;
  color: string | null;
  from_name: string;
  to_name: string;
  stops: string[];
  path: [number, number][];
  distance_m: number;
  minutes: number;
};

export type Journey = { legs: Leg[]; total_minutes: number; transfers: number; warnings: string[] };

export type IncidentKind =
  | 'closure'
  | 'accident'
  | 'vip_movement'
  | 'protest'
  | 'construction'
  | 'flooding'
  | 'other';

export type Incident = {
  id: number;
  kind: IncidentKind;
  severity: 'low' | 'medium' | 'high';
  title: string;
  summary: string;
  area_name: string;
  lat: number;
  lng: number;
  radius_m: number;
  source: 'rss' | 'instagram' | 'whatsapp' | 'crowd';
  source_url: string | null;
  confidence: number;
  reports: number;
  upvotes: number;
  downvotes: number;
  created_at: string;
  expires_at: string;
  confirmed: boolean;
};

export type RouteOption = {
  index: number;
  description: string;
  duration_s: number;
  distance_m: number;
  path: [number, number][];
  via_detour: boolean;
  blocked_by: number[];
};

export type DrivePlan = {
  primary: RouteOption | null;
  alternatives: RouteOption[];
  blocked_by: Incident[];
  rerouted: boolean;
  reason: string;
};

export type Interest = 'history' | 'nature' | 'food' | 'shopping' | 'religious' | 'family' | 'culture';

export type Place = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  category: 'attraction' | 'restaurant';
  rating: number | null;
  user_ratings: number | null;
  address: string | null;
  tags: string[];
  visit_min: number;
};

export type DayPlan = {
  day: number;
  date: string;
  area: string;
  stops: { time: string; place: Place; duration_min: number; note: string }[];
  lunch: Place | null;
  dinner: Place | null;
};

export type Itinerary = { days: DayPlan[]; notes: string[]; generated_by: 'gemini' | 'rules' };

export type GeoJSON = { type: 'FeatureCollection'; features: any[] };

export type MapLine = { id: string; color: string; path: LatLng[]; width?: number; dashed?: boolean };
export type MapMarker = {
  id: string;
  position: LatLng;
  color: string;
  label?: string; // short text inside the dot (e.g. "1")
  title?: string;
  kind?: 'station' | 'incident' | 'stop' | 'me';
};
