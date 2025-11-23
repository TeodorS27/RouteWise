export interface RouteOrder {
  orderId: string;
  address: string;
  coordinates: [number, number];
  weight_kg: number;
  priority: string;
  window_start: string;
  window_end: string;
  arrival_time?: string;
  departure_time?: string;
  sequence: number;
}

export interface RouteSegment {
  segment_number: number;
  from_address: string;
  to_address: string;
  from_time?: string | null;
  to_time?: string | null;
  distance_km: number;
  time_minutes: number;
  cumulative_distance_km: number;
  cumulative_time_minutes: number;
  co2_kg: number;
}

export interface VehicleInfo {
  id: string;
  name: string;
  type: string;
  co2_per_km: number;
  capacity_kg: number;
}

export interface RouteResult {
  route_id: string;
  route_number?: number;
  starting_package?: string;
  allowed_regions?: string[];
  time_bucket?: number;
  time_bucket_label?: string;
  vehicle: VehicleInfo;
  polyline: [number, number][];
  visits: RouteOrder[];
  segments: RouteSegment[];
  distance_km: number;
  time_minutes: number;
  co2_kg: number;
  weight_kg: number;
  deliveries_count: number;
  efficiency?: number;
}

export interface RoutePlanSummary {
  total_routes: number;
  total_deliveries: number;
  skipped_deliveries: number;
  total_distance_km: number;
  total_time_minutes: number;
  total_co2_kg: number;
  co2_saved_kg: number;
  average_efficiency?: number;
  optimization_mode?: string;
  time_buckets_used?: string[];
}

export interface RoutePlanResult {
  success: boolean;
  routes: RouteResult[];
  summary: RoutePlanSummary;
}
