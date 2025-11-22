import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Earth's radius in kilometers (same as Java implementation)
const EARTH_RADIUS_KM = 6371.0088;

/**
 * Calculate distance between two points using Haversine formula
 * Based on the HaversineDrivingTimeCalculator from the Java implementation
 * @param lat1 - Latitude of first point
 * @param lon1 - Longitude of first point
 * @param lat2 - Latitude of second point
 * @param lon2 - Longitude of second point
 * @returns Distance in kilometers
 */
function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  
  return EARTH_RADIUS_KM * c;
}

/**
 * Convert degrees to radians
 */
function toRadians(degrees: number): number {
  return degrees * (Math.PI / 180);
}

/**
 * Calculate driving time in seconds based on distance
 * Assumes average speed of 50 km/h for urban areas (Ljubljana)
 */
function calculateDrivingTime(distanceKm: number): number {
  const AVERAGE_SPEED_KMH = 50;
  return (distanceKm / AVERAGE_SPEED_KMH) * 3600; // Convert hours to seconds
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { coordinates, deliveries, vehicleId } = await req.json();
    const MAPBOX_TOKEN = Deno.env.get('MAPBOX_API_KEY');

    if (!MAPBOX_TOKEN) {
      throw new Error('MAPBOX_API_KEY not configured');
    }

    console.log('Calculating route for', coordinates.length, 'stops with vehicle', vehicleId);

    // Calculate total distance using Haversine formula (same as Java implementation)
    let totalDistanceKm = 0;
    const distanceMatrix: number[][] = [];
    
    for (let i = 0; i < coordinates.length - 1; i++) {
      const [lon1, lat1] = coordinates[i];
      const [lon2, lat2] = coordinates[i + 1];
      const segmentDistance = haversineDistance(lat1, lon1, lat2, lon2);
      totalDistanceKm += segmentDistance;
      distanceMatrix.push([lon1, lat1, lon2, lat2, segmentDistance]);
      
      console.log(`Segment ${i}: ${segmentDistance.toFixed(2)} km`);
    }

    console.log('Total distance (Haversine):', totalDistanceKm.toFixed(2), 'km');

    // Build Mapbox Directions API URL for route geometry
    const coordinatesString = coordinates.map((c: [number, number]) => `${c[0]},${c[1]}`).join(';');
    const directionsUrl = `https://api.mapbox.com/directions/v5/mapbox/driving/${coordinatesString}?geometries=geojson&access_token=${MAPBOX_TOKEN}`;

    const response = await fetch(directionsUrl);
    const data = await response.json();

    if (!data.routes || data.routes.length === 0) {
      throw new Error('No route found');
    }

    const route = data.routes[0];
    const mapboxDistanceKm = route.distance / 1000; // Mapbox distance for comparison
    
    // Use Haversine distance (more accurate for direct routing like in Java implementation)
    const distanceKm = totalDistanceKm;
    
    console.log('Mapbox distance:', mapboxDistanceKm.toFixed(2), 'km');
    console.log('Using Haversine distance:', distanceKm.toFixed(2), 'km');

    // Initialize Supabase client
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    // Get vehicle CO2 emission rate
    const { data: vehicle } = await supabase
      .from('vehicles')
      .select('co2_per_km, name, type')
      .eq('id', vehicleId)
      .single();

    if (!vehicle) {
      throw new Error('Vehicle not found');
    }

    const totalCO2 = distanceKm * vehicle.co2_per_km;
    const totalWeight = deliveries.reduce((sum: number, d: any) => sum + d.weight_kg, 0);

    // Create route record
    const { data: routeData, error: routeError } = await supabase
      .from('routes')
      .insert({
        vehicle_id: vehicleId,
        total_distance_km: distanceKm,
        total_co2_kg: totalCO2,
        total_weight_kg: totalWeight,
        status: 'pending'
      })
      .select()
      .single();

    if (routeError) throw routeError;

    // Create delivery records
    const deliveryRecords = deliveries.map((d: any, index: number) => ({
      route_id: routeData.id,
      order_id: d.orderId,
      address: d.address,
      latitude: d.coordinates[1],
      longitude: d.coordinates[0],
      weight_kg: d.weight_kg,
      priority: d.priority,
      window_start: d.window_start,
      window_end: d.window_end,
      zone_name: d.zone_name,
      sequence_number: index + 1
    }));

    const { error: deliveriesError } = await supabase
      .from('deliveries')
      .insert(deliveryRecords);

    if (deliveriesError) throw deliveriesError;

    return new Response(JSON.stringify({
      route: route.geometry,
      distance_km: distanceKm,
      co2_kg: totalCO2,
      route_id: routeData.id,
      vehicle: vehicle
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Route calculation error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
