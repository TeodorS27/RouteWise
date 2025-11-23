import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Earth's radius in kilometers
const EARTH_RADIUS_KM = 6371.0088;

// Configuration
const DEPOT_LOCATION = { lat: 46.050519, lng: 14.459500, name: 'Tehnološki park 22A, 1000 Ljubljana' };
const AVERAGE_SPEED_KMH = 50;
const TIME_BUCKET_HOURS = 2; // 2-hour time windows
const DAY_START_HOUR = 8; // Day starts at 8 AM

// Vehicle types with capacities and CO2 emissions
interface VehicleType {
  type: string;
  capacity_kg: number;
  co2_per_km: number;
  max_distance_km?: number;
}

const VEHICLE_CATALOG: VehicleType[] = [
  { type: 'bike', capacity_kg: 5, co2_per_km: 0.01, max_distance_km: 15 },
  { type: 'electric_van', capacity_kg: 50, co2_per_km: 0.08 },
  { type: 'van', capacity_kg: 100, co2_per_km: 0.18 },
  { type: 'truck', capacity_kg: 500, co2_per_km: 0.28 }
];

interface OrderInput {
  orderId: string;
  address: string;
  coordinates: [number, number];
  weight_kg: number;
  priority: string;
  window_start: string;
  window_end: string;
  zone_name?: string;
  service_duration_minutes?: number;
}

interface OptimizedVisit {
  orderId: string;
  address: string;
  coordinates: [number, number];
  weight_kg: number;
  priority: string;
  window_start: string;
  window_end: string;
  zone_name?: string;
  service_duration_minutes: number;
  arrival_time?: string;
  departure_time?: string;
  sequence: number;
}

function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

function toRadians(degrees: number): number {
  return degrees * (Math.PI / 180);
}

function calculateDrivingTime(distanceKm: number): number {
  return (distanceKm / AVERAGE_SPEED_KMH) * 3600; // seconds
}

function timeToMinutes(timeStr: string): number {
  const [hours, minutes] = timeStr.split(':').map(Number);
  return hours * 60 + minutes;
}

function timeToDate(timeStr: string, baseDate: Date = new Date()): Date {
  const [hours, minutes] = timeStr.split(':').map(Number);
  const date = new Date(baseDate);
  date.setHours(hours, minutes, 0, 0);
  return date;
}

function formatTime(date: Date): string {
  return date.toISOString();
}

function getTimeBucket(timeStr: string): number {
  const minutes = timeToMinutes(timeStr);
  const dayStartMinutes = DAY_START_HOUR * 60;
  const bucketMinutes = TIME_BUCKET_HOURS * 60;
  return Math.floor((minutes - dayStartMinutes) / bucketMinutes);
}

function formatTimeBucket(bucket: number): string {
  const startHour = DAY_START_HOUR + bucket * TIME_BUCKET_HOURS;
  const endHour = startHour + TIME_BUCKET_HOURS;
  return `${String(startHour).padStart(2, '0')}:00 - ${String(endHour).padStart(2, '0')}:00`;
}

function areTimeWindowsCompatible(window1Start: string, window1End: string, window2Start: string, window2End: string): boolean {
  const bucket1 = getTimeBucket(window1Start);
  const bucket2 = getTimeBucket(window2Start);
  return bucket1 === bucket2;
}

function groupByTimeWindow(deliveries: OrderInput[]): Map<number, OrderInput[]> {
  const buckets = new Map<number, OrderInput[]>();
  
  for (const delivery of deliveries) {
    const bucket = getTimeBucket(delivery.window_start);
    if (!buckets.has(bucket)) {
      buckets.set(bucket, []);
    }
    buckets.get(bucket)!.push(delivery);
  }
  
  return buckets;
}

function selectOptimalVehicleForRoute(deliveries: OrderInput[], availableVehicles: any[]): any {
  const totalWeight = deliveries.reduce((sum, d) => sum + d.weight_kg, 0);
  const depotLat = DEPOT_LOCATION.lat;
  const depotLng = DEPOT_LOCATION.lng;
  
  // Check if any delivery is outside 15km radius (bikes can't go outside this radius)
  const maxDistance = Math.max(...deliveries.map(d => 
    haversineDistance(depotLat, depotLng, d.coordinates[1], d.coordinates[0])
  ));
  
  const bikeRadiusKm = 15;
  const isBikeSuitable = maxDistance <= bikeRadiusKm;
  
  // Find suitable vehicle types from catalog
  let suitableTypes = VEHICLE_CATALOG.filter(vt => vt.capacity_kg >= totalWeight);
  
  // If any delivery is outside 15km radius, bikes cannot be used
  if (!isBikeSuitable) {
    suitableTypes = suitableTypes.filter(vt => vt.type !== 'bike');
    console.log(`  Max delivery distance: ${maxDistance.toFixed(1)}km - bikes excluded (>15km radius)`);
  }
  
  if (suitableTypes.length === 0) {
    suitableTypes = [VEHICLE_CATALOG[VEHICLE_CATALOG.length - 1]]; // Use largest
  }
  
  // Select most CO2-efficient vehicle type
  const bestType = suitableTypes.reduce((best, current) => 
    current.co2_per_km < best.co2_per_km ? current : best
  );
  
  // Find matching vehicle from database
  const vehicle = availableVehicles.find(v => v.type === bestType.type);
  return vehicle || availableVehicles[0];
}

function optimizeRouteSequence(origin: [number, number], deliveries: OrderInput[], baseDate: Date): OptimizedVisit[] {
  const priorityWeight: { [key: string]: number } = { express: 3, urgent: 2, standard: 1 };
  
  // Sort by priority, then earliest time window, then nearest neighbor
  const sorted = [...deliveries].sort((a, b) => {
    const aPriority = priorityWeight[a.priority?.toLowerCase()] || 1;
    const bPriority = priorityWeight[b.priority?.toLowerCase()] || 1;
    if (aPriority !== bPriority) return bPriority - aPriority;
    
    const aTime = timeToMinutes(a.window_start);
    const bTime = timeToMinutes(b.window_start);
    if (aTime !== bTime) return aTime - bTime;
    
    const distA = haversineDistance(origin[1], origin[0], a.coordinates[1], a.coordinates[0]);
    const distB = haversineDistance(origin[1], origin[0], b.coordinates[1], b.coordinates[0]);
    return distA - distB;
  });
  
  // Calculate arrival and departure times
  const optimized: OptimizedVisit[] = [];
  let currentTime = new Date(baseDate);
  let currentPos = origin;
  
  for (let i = 0; i < sorted.length; i++) {
    const delivery = sorted[i];
    const distance = haversineDistance(currentPos[1], currentPos[0], delivery.coordinates[1], delivery.coordinates[0]);
    const travelTimeSeconds = calculateDrivingTime(distance);
    
    // Add travel time to current time
    currentTime = new Date(currentTime.getTime() + travelTimeSeconds * 1000);
    
    // Check if we arrive before earliest time
    const earliestTime = timeToDate(delivery.window_start, baseDate);
    if (currentTime < earliestTime) {
      currentTime = earliestTime;
    }
    
    const arrivalTime = new Date(currentTime);
    const serviceDuration = delivery.service_duration_minutes || 5;
    const departureTime = new Date(currentTime.getTime() + serviceDuration * 60 * 1000);
    
    optimized.push({
      ...delivery,
      service_duration_minutes: serviceDuration,
      arrival_time: formatTime(arrivalTime),
      departure_time: formatTime(departureTime),
      sequence: i + 1
    });
    
    currentTime = departureTime;
    currentPos = delivery.coordinates;
  }
  
  return optimized;
}

function splitDeliveriesByCapacity(deliveries: OrderInput[], vehicles: any[]): OrderInput[][] {
  const sortedVehicles = [...vehicles].sort((a, b) => a.co2_per_km - b.co2_per_km);
  const routes: OrderInput[][] = [];
  let remainingDeliveries = [...deliveries];
  
  while (remainingDeliveries.length > 0) {
    let currentLoad: OrderInput[] = [];
    let currentWeight = 0;
    
    // Use first suitable vehicle
    for (const vehicle of sortedVehicles) {
      currentLoad = [];
      currentWeight = 0;
      
      for (const delivery of remainingDeliveries) {
        if (currentWeight + delivery.weight_kg <= vehicle.capacity_kg) {
          currentLoad.push(delivery);
          currentWeight += delivery.weight_kg;
        }
      }
      
      if (currentLoad.length > 0) break;
    }
    
    if (currentLoad.length === 0) {
      const largestVehicle = sortedVehicles[sortedVehicles.length - 1];
      for (const delivery of remainingDeliveries) {
        if (currentWeight + delivery.weight_kg <= largestVehicle.capacity_kg) {
          currentLoad.push(delivery);
          currentWeight += delivery.weight_kg;
        }
      }
    }
    
    if (currentLoad.length > 0) {
      routes.push(currentLoad);
      remainingDeliveries = remainingDeliveries.filter(d => !currentLoad.includes(d));
    } else {
      break;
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

    console.log('Processing', deliveries.length, 'deliveries with advanced optimization');

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    const { data: vehicles, error: vehiclesError } = await supabase
      .from('vehicles')
      .select('*')
      .eq('available', true)
      .order('co2_per_km', { ascending: true });
    
    if (vehiclesError || !vehicles || vehicles.length === 0) {
      throw new Error('No vehicles available');
    }

    // Group deliveries by 2-hour time windows
    const timeBuckets = groupByTimeWindow(deliveries);
    console.log(`Grouped into ${timeBuckets.size} time buckets:`, Array.from(timeBuckets.keys()).map(b => formatTimeBucket(b)).join(', '));
    
    // Process all time buckets
    const allRouteResults = [];
    const baseDate = new Date();
    const origin: [number, number] = coordinates[0];
    
    for (const [bucket, bucketDeliveries] of timeBuckets.entries()) {
      console.log(`\nProcessing bucket ${formatTimeBucket(bucket)} with ${bucketDeliveries.length} deliveries`);
      
      const totalWeight = bucketDeliveries.reduce((sum, d) => sum + d.weight_kg, 0);
      const maxCapacity = Math.max(...vehicles.map(v => v.capacity_kg));
      
      // Split into vehicle loads if needed
      const vehicleLoads = totalWeight > maxCapacity 
        ? splitDeliveriesByCapacity(bucketDeliveries, vehicles)
        : [bucketDeliveries];
      
      console.log(`  Split into ${vehicleLoads.length} vehicle load(s)`);
      
      for (let loadIndex = 0; loadIndex < vehicleLoads.length; loadIndex++) {
        const loadDeliveries = vehicleLoads[loadIndex];
        const loadWeight = loadDeliveries.reduce((sum, d) => sum + d.weight_kg, 0);
        
        // Select optimal vehicle
        const selectedVehicle = selectOptimalVehicleForRoute(loadDeliveries, vehicles);
        console.log(`  Load ${loadIndex + 1}: ${loadDeliveries.length} deliveries, ${loadWeight.toFixed(2)}kg -> ${selectedVehicle.type}`);
        
        // Optimize sequence and calculate times
        const optimizedVisits = optimizeRouteSequence(origin, loadDeliveries, baseDate);
        
        // Build coordinates for route
        const optimizedCoordinates = [
          origin,
          ...optimizedVisits.map(v => v.coordinates),
          origin
        ];

        // Calculate segments with timing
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
          
          let fromAddress = DEPOT_LOCATION.name;
          let toAddress = DEPOT_LOCATION.name;
          let fromTime = null;
          let toTime = null;
          
          if (i > 0) {
            fromAddress = optimizedVisits[i - 1].address;
            fromTime = optimizedVisits[i - 1].departure_time;
          }
          if (i < optimizedVisits.length) {
            toAddress = optimizedVisits[i].address;
            toTime = optimizedVisits[i].arrival_time;
          }
          
          segments.push({
            segment_number: i + 1,
            from_address: fromAddress,
            to_address: toAddress,
            from_time: fromTime,
            to_time: toTime,
            distance_km: segmentDistance,
            time_minutes: segmentTime / 60,
            cumulative_distance_km: cumulativeDistance,
            cumulative_time_minutes: cumulativeTime / 60,
            co2_kg: segmentDistance * (selectedVehicle.co2_per_km / 1000)
          });
        }

        const totalDistanceKm = cumulativeDistance;
        console.log(`  Total: ${totalDistanceKm.toFixed(2)}km, ${(cumulativeTime/60).toFixed(1)}min`);
        
        // Get Mapbox route geometry - Mapbox has a limit of 25 coordinates per request
        let route;
        
        if (optimizedCoordinates.length <= 25) {
          // Use Mapbox for accurate routing with 25 or fewer waypoints
          const coordinatesString = optimizedCoordinates.map((c: [number, number]) => `${c[0]},${c[1]}`).join(';');
          const directionsUrl = `https://api.mapbox.com/directions/v5/mapbox/driving/${coordinatesString}?geometries=geojson&access_token=${MAPBOX_TOKEN}`;

          const response = await fetch(directionsUrl);
          const data = await response.json();

          if (!data.routes || data.routes.length === 0) {
            throw new Error('No route found from Mapbox');
          }

          route = data.routes[0];
        } else {
          // For routes with more than 25 waypoints, use simplified straight-line geometry
          // This is necessary because Mapbox limits requests to 25 coordinates
          console.log(`  Using simplified routing for ${optimizedCoordinates.length} waypoints (exceeds Mapbox limit of 25)`);
          
          route = {
            geometry: {
              type: 'LineString',
              coordinates: optimizedCoordinates
            },
            distance: totalDistanceKm * 1000, // convert to meters
            duration: cumulativeTime
          };
        }
        const totalCO2 = totalDistanceKm * (selectedVehicle.co2_per_km / 1000);
        
        // Save to database
        const { data: routeData, error: routeError } = await supabase
          .from('routes')
          .insert({
            vehicle_id: selectedVehicle.id,
            total_distance_km: totalDistanceKm,
            total_co2_kg: totalCO2,
            total_weight_kg: loadWeight,
            status: 'pending'
          })
          .select()
          .single();

        if (routeError) throw routeError;

        // Save deliveries
        const deliveryRecords = optimizedVisits.map((v) => ({
          route_id: routeData.id,
          order_id: v.orderId,
          address: v.address,
          latitude: v.coordinates[1],
          longitude: v.coordinates[0],
          weight_kg: v.weight_kg,
          priority: v.priority,
          window_start: v.window_start,
          window_end: v.window_end,
          zone_name: v.zone_name,
          sequence_number: v.sequence
        }));

        const { error: deliveriesError } = await supabase
          .from('deliveries')
          .insert(deliveryRecords);

        if (deliveriesError) throw deliveriesError;

        allRouteResults.push({
          route_id: routeData.id,
          time_bucket: bucket,
          time_bucket_label: formatTimeBucket(bucket),
          vehicle: selectedVehicle,
          polyline: route.geometry.coordinates,
          visits: optimizedVisits,
          segments,
          distance_km: totalDistanceKm,
          time_minutes: cumulativeTime / 60,
          co2_kg: totalCO2,
          weight_kg: loadWeight,
          deliveries_count: optimizedVisits.length
        });
      }
    }
    
    // Calculate totals and CO2 savings
    const totalCO2 = allRouteResults.reduce((sum, r) => sum + r.co2_kg, 0);
    const totalDistance = allRouteResults.reduce((sum, r) => sum + r.distance_km, 0);
    const totalDeliveries = allRouteResults.reduce((sum, r) => sum + r.deliveries_count, 0);
    const totalTime = allRouteResults.reduce((sum, r) => sum + r.time_minutes, 0);
    
    // Calculate CO2 savings (compare to worst case scenario with trucks)
    const worstCaseCO2 = totalDistance * 0.28; // truck emissions
    const co2Saved = worstCaseCO2 - totalCO2;
    
    console.log(`\n✓ Optimization complete: ${allRouteResults.length} routes, ${totalDeliveries}/${deliveries.length} deliveries`);
    console.log(`  Distance: ${totalDistance.toFixed(2)}km, Time: ${totalTime.toFixed(1)}min`);
    console.log(`  CO2: ${totalCO2.toFixed(2)}kg (saved ${co2Saved.toFixed(2)}kg vs trucks)`);

    return new Response(JSON.stringify({
      success: true,
      routes: allRouteResults,
      summary: {
        total_routes: allRouteResults.length,
        total_deliveries: totalDeliveries,
        skipped_deliveries: deliveries.length - totalDeliveries,
        total_distance_km: totalDistance,
        total_time_minutes: totalTime,
        total_co2_kg: totalCO2,
        co2_saved_kg: co2Saved,
        time_buckets_used: Array.from(new Set(allRouteResults.map(r => r.time_bucket_label)))
      }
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
