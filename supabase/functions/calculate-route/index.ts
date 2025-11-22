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

/**
 * Parse time window string (HH:MM) to minutes since midnight
 */
function timeToMinutes(timeStr: string): number {
  const [hours, minutes] = timeStr.split(':').map(Number);
  return hours * 60 + minutes;
}

/**
 * Check if two time windows overlap or are within 2 hours of each other
 */
function areTimeWindowsCompatible(window1Start: string, window1End: string, window2Start: string, window2End: string): boolean {
  const w1Start = timeToMinutes(window1Start);
  const w1End = timeToMinutes(window1End);
  const w2Start = timeToMinutes(window2Start);
  const w2End = timeToMinutes(window2End);
  
  // Check if windows overlap or are within 2 hours (120 minutes)
  const gap = Math.min(Math.abs(w1Start - w2End), Math.abs(w2Start - w1End));
  return gap <= 120 || (w1Start <= w2End && w2Start <= w1End);
}

/**
 * Group deliveries by compatible time windows
 */
function groupByTimeWindow(deliveries: any[]): any[][] {
  const groups: any[][] = [];
  const used = new Set<number>();
  
  for (let i = 0; i < deliveries.length; i++) {
    if (used.has(i)) continue;
    
    const group = [deliveries[i]];
    used.add(i);
    
    for (let j = i + 1; j < deliveries.length; j++) {
      if (used.has(j)) continue;
      
      // Check if this delivery is compatible with all deliveries in the group
      const compatible = group.every(d => 
        areTimeWindowsCompatible(d.window_start, d.window_end, deliveries[j].window_start, deliveries[j].window_end)
      );
      
      if (compatible) {
        group.push(deliveries[j]);
        used.add(j);
      }
    }
    
    groups.push(group);
  }
  
  return groups;
}

/**
 * Optimize route based on priority and distance
 */
function optimizeRoute(origin: [number, number], deliveries: any[]): any[] {
  // Sort by priority first (express > urgent > standard), then by distance from origin
  const priorityWeight: { [key: string]: number } = { express: 3, urgent: 2, standard: 1 };
  
  return deliveries.sort((a, b) => {
    const aPriority = a.priority?.toLowerCase() || 'standard';
    const bPriority = b.priority?.toLowerCase() || 'standard';
    const priorityDiff = (priorityWeight[bPriority] || 1) - (priorityWeight[aPriority] || 1);
    if (priorityDiff !== 0) return priorityDiff;
    
    // If same priority, sort by distance from current position (greedy nearest neighbor)
    const distA = haversineDistance(origin[1], origin[0], a.coordinates[1], a.coordinates[0]);
    const distB = haversineDistance(origin[1], origin[0], b.coordinates[1], b.coordinates[0]);
    return distA - distB;
  });
}

/**
 * Select optimal vehicle based on weight and CO2 efficiency
 */
async function selectOptimalVehicle(totalWeight: number, supabase: any): Promise<any> {
  const { data: vehicles, error } = await supabase
    .from('vehicles')
    .select('*')
    .eq('available', true)
    .order('co2_per_km', { ascending: true }); // Order by CO2 efficiency
  
  if (error || !vehicles || vehicles.length === 0) {
    throw new Error('No vehicles available');
  }
  
  // Find the most CO2-efficient vehicle that can handle the weight
  const suitableVehicle = vehicles.find((v: any) => v.capacity_kg >= totalWeight);
  
  if (!suitableVehicle) {
    // If no single vehicle can handle it, return the largest vehicle
    return vehicles[vehicles.length - 1];
  }
  
  return suitableVehicle;
}

/**
 * Split deliveries into multiple vehicle loads if needed
 */
function splitDeliveriesByCapacity(deliveries: any[], vehicles: any[]): any[][] {
  const sortedVehicles = [...vehicles].sort((a, b) => a.co2_per_km - b.co2_per_km);
  const routes: any[][] = [];
  let remainingDeliveries = [...deliveries];
  
  while (remainingDeliveries.length > 0) {
    let currentLoad: any[] = [];
    let currentWeight = 0;
    let selectedVehicle = null;
    
    // Try to fill with the most CO2-efficient vehicle first
    for (const vehicle of sortedVehicles) {
      currentLoad = [];
      currentWeight = 0;
      
      for (const delivery of remainingDeliveries) {
        if (currentWeight + delivery.weight_kg <= vehicle.capacity_kg) {
          currentLoad.push(delivery);
          currentWeight += delivery.weight_kg;
        }
      }
      
      if (currentLoad.length > 0) {
        selectedVehicle = vehicle;
        break;
      }
    }
    
    if (currentLoad.length === 0) {
      // If we can't fit anything, take what we can with the largest vehicle
      const largestVehicle = sortedVehicles[sortedVehicles.length - 1];
      for (const delivery of remainingDeliveries) {
        if (currentWeight + delivery.weight_kg <= largestVehicle.capacity_kg) {
          currentLoad.push(delivery);
          currentWeight += delivery.weight_kg;
        }
      }
      selectedVehicle = largestVehicle;
    }
    
    if (currentLoad.length > 0) {
      routes.push(currentLoad.map(d => ({ ...d, vehicle: selectedVehicle })));
      remainingDeliveries = remainingDeliveries.filter(d => !currentLoad.includes(d));
    } else {
      break; // Prevent infinite loop
    }
  }
  
  return routes;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { coordinates, deliveries } = await req.json();
    const MAPBOX_TOKEN = Deno.env.get('MAPBOX_API_KEY');

    if (!MAPBOX_TOKEN) {
      throw new Error('MAPBOX_API_KEY not configured');
    }

    console.log('Auto-selecting vehicles for', deliveries.length, 'deliveries');

    // Initialize Supabase client
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    // Get all available vehicles
    const { data: vehicles, error: vehiclesError } = await supabase
      .from('vehicles')
      .select('*')
      .eq('available', true)
      .order('co2_per_km', { ascending: true });
    
    if (vehiclesError || !vehicles || vehicles.length === 0) {
      throw new Error('No vehicles available');
    }

    // Group deliveries by compatible time windows (2-hour window)
    const timeGroups = groupByTimeWindow(deliveries);
    console.log(`Grouped into ${timeGroups.length} time-compatible groups`);
    
    // Select the largest compatible group (most deliveries in same time window)
    const selectedGroup = timeGroups.reduce((max, group) => 
      group.length > max.length ? group : max
    , timeGroups[0]);
    
    console.log(`Selected group with ${selectedGroup.length} deliveries`);
    
    // Calculate total weight
    const totalWeight = selectedGroup.reduce((sum, d) => sum + d.weight_kg, 0);
    console.log(`Total weight: ${totalWeight.toFixed(2)} kg`);
    
    // Check if we need multiple vehicles
    const maxCapacity = Math.max(...vehicles.map(v => v.capacity_kg));
    const needsMultipleVehicles = totalWeight > maxCapacity;
    
    if (needsMultipleVehicles) {
      console.log('Total weight exceeds single vehicle capacity, splitting into multiple routes');
    }
    
    // Origin point (first coordinate)
    const origin = coordinates[0];
    
    // Split deliveries by vehicle capacity if needed
    const vehicleRoutes = needsMultipleVehicles 
      ? splitDeliveriesByCapacity(selectedGroup, vehicles)
      : [[...selectedGroup]];
    
    console.log(`Creating ${vehicleRoutes.length} route(s)`);
    
    // Process each route
    const allRouteResults = [];
    
    for (let routeIndex = 0; routeIndex < vehicleRoutes.length; routeIndex++) {
      const routeDeliveries = vehicleRoutes[routeIndex];
      const deliveryWeight = routeDeliveries.reduce((sum, d) => sum + (d.weight_kg || 0), 0);
      
      // Select optimal vehicle for this route
      const selectedVehicle = await selectOptimalVehicle(deliveryWeight, supabase);
      console.log(`Route ${routeIndex + 1}: ${routeDeliveries.length} deliveries, ${deliveryWeight.toFixed(2)} kg, vehicle: ${selectedVehicle.name}`);
      
      // Optimize route: sort by priority and distance
      const optimizedDeliveries = optimizeRoute(origin, routeDeliveries);
    
      // Build optimized coordinates
      const optimizedCoordinates = [
        origin,
        ...optimizedDeliveries.map(d => d.coordinates),
        origin // Return to origin
      ];

      // Calculate segment-by-segment metrics
      const segments: any[] = [];
      let cumulativeDistance = 0;
      let cumulativeTime = 0;
      
      for (let i = 0; i < optimizedCoordinates.length - 1; i++) {
        const [lon1, lat1] = optimizedCoordinates[i];
        const [lon2, lat2] = optimizedCoordinates[i + 1];
        const segmentDistance = haversineDistance(lat1, lon1, lat2, lon2);
        const segmentTime = calculateDrivingTime(segmentDistance);
        
        cumulativeDistance += segmentDistance;
        cumulativeTime += segmentTime;
        
        // Determine addresses
        let fromAddress = 'Origin (Tehnološki park 22A, 1000 Ljubljana)';
        let toAddress = 'Origin (Tehnološki park 22A, 1000 Ljubljana)';
        
        if (i > 0) {
          fromAddress = optimizedDeliveries[i - 1].address;
        }
        if (i < optimizedDeliveries.length) {
          toAddress = optimizedDeliveries[i].address;
        }
        
        segments.push({
          segment_number: i + 1,
          from_address: fromAddress,
          to_address: toAddress,
          distance_km: segmentDistance,
          time_minutes: segmentTime / 60,
          cumulative_distance_km: cumulativeDistance,
          cumulative_time_minutes: cumulativeTime / 60
        });
        
        console.log(`Segment ${i + 1}: ${segmentDistance.toFixed(2)} km, ${(segmentTime / 60).toFixed(1)} min`);
      }

      const totalDistanceKm = cumulativeDistance;
      console.log('Total distance (Haversine):', totalDistanceKm.toFixed(2), 'km');
      console.log('Total time:', (cumulativeTime / 60).toFixed(1), 'minutes');

      // Build Mapbox Directions API URL for route geometry
      const coordinatesString = optimizedCoordinates.map((c: [number, number]) => `${c[0]},${c[1]}`).join(';');
      const directionsUrl = `https://api.mapbox.com/directions/v5/mapbox/driving/${coordinatesString}?geometries=geojson&access_token=${MAPBOX_TOKEN}`;

      const response = await fetch(directionsUrl);
      const data = await response.json();

      if (!data.routes || data.routes.length === 0) {
        throw new Error('No route found');
      }

      const route = data.routes[0];
      const mapboxDistanceKm = route.distance / 1000;
      
      console.log('Mapbox distance:', mapboxDistanceKm.toFixed(2), 'km');
      console.log('Using optimized Haversine distance:', totalDistanceKm.toFixed(2), 'km');

      const totalCO2 = totalDistanceKm * selectedVehicle.co2_per_km;
      const currentRouteWeight = optimizedDeliveries.reduce((sum: number, d: any) => sum + d.weight_kg, 0);
      
      // Add CO2 emissions to each segment
      const segmentsWithCO2 = segments.map(seg => ({
        ...seg,
        co2_kg: seg.distance_km * selectedVehicle.co2_per_km
      }));

      // Create route record
      const { data: routeData, error: routeError } = await supabase
        .from('routes')
        .insert({
          vehicle_id: selectedVehicle.id,
          total_distance_km: totalDistanceKm,
          total_co2_kg: totalCO2,
          total_weight_kg: currentRouteWeight,
          status: 'pending'
        })
        .select()
        .single();

      if (routeError) throw routeError;

      // Create delivery records for optimized deliveries
      const deliveryRecords = optimizedDeliveries.map((d: any, index: number) => ({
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

      allRouteResults.push({
        route: route.geometry,
        distance_km: totalDistanceKm,
        co2_kg: totalCO2,
        route_id: routeData.id,
        vehicle: selectedVehicle,
        segments: segmentsWithCO2,
        total_time_minutes: cumulativeTime / 60,
        deliveries_count: optimizedDeliveries.length,
        route_weight_kg: currentRouteWeight
      });
    }

    // Return combined results (for now, return first route, but structure supports multiple)
    const primaryRoute = allRouteResults[0];
    const totalCO2AllRoutes = allRouteResults.reduce((sum, r) => sum + r.co2_kg, 0);
    const totalDistanceAllRoutes = allRouteResults.reduce((sum, r) => sum + r.distance_km, 0);
    const totalDeliveries = allRouteResults.reduce((sum, r) => sum + r.deliveries_count, 0);

    return new Response(JSON.stringify({
      route: primaryRoute.route,
      distance_km: primaryRoute.distance_km,
      co2_kg: primaryRoute.co2_kg,
      route_id: primaryRoute.route_id,
      vehicle: primaryRoute.vehicle,
      segments: primaryRoute.segments,
      total_time_minutes: primaryRoute.total_time_minutes,
      deliveries_count: primaryRoute.deliveries_count,
      skipped_deliveries: deliveries.length - totalDeliveries,
      all_routes: allRouteResults,
      total_routes: allRouteResults.length,
      total_co2_all_routes: totalCO2AllRoutes,
      total_distance_all_routes: totalDistanceAllRoutes,
      vehicle_selection_reason: `Auto-selected ${primaryRoute.vehicle.name} for ${primaryRoute.route_weight_kg.toFixed(1)}kg load (capacity: ${primaryRoute.vehicle.capacity_kg}kg, CO₂: ${primaryRoute.vehicle.co2_per_km}kg/km)`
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
