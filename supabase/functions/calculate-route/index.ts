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

// Ljubljana region adjacency map
const REGION_ADJACENCY: { [key: string]: string[] } = {
  'Center': ['Bežigrad', 'Moste', 'Šiška', 'Vič'],
  'Bežigrad': ['Center', 'Moste', 'Šiška'],
  'Moste': ['Center', 'Bežigrad', 'Polje', 'Rudnik'],
  'Šiška': ['Center', 'Bežigrad', 'Vič'],
  'Vič': ['Center', 'Šiška', 'Rudnik'],
  'Rudnik': ['Vič', 'Moste', 'Polje'],
  'Polje': ['Moste', 'Rudnik']
};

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
  region?: string;
  timestamp?: string;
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

function getAllowedRegions(startRegion: string): string[] {
  const adjacent = REGION_ADJACENCY[startRegion] || [];
  return [startRegion, ...adjacent];
}

function sortDeliveriesByTimestamp(deliveries: OrderInput[]): OrderInput[] {
  return [...deliveries].sort((a, b) => {
    const timeA = a.timestamp || a.window_start;
    const timeB = b.timestamp || b.window_start;
    return timeToMinutes(timeA) - timeToMinutes(timeB);
  });
}

function optimizeRouteWithTSP(origin: [number, number], fixedFirst: OrderInput, remainingDeliveries: OrderInput[], mode: 'distance' | 'co2' | 'efficiency' = 'distance', vehicleCO2: number = 0.18): OrderInput[] {
  if (remainingDeliveries.length === 0) {
    return [fixedFirst];
  }
  
  if (remainingDeliveries.length === 1) {
    return [fixedFirst, remainingDeliveries[0]];
  }
  
  // For small sets, try all permutations (brute force TSP)
  if (remainingDeliveries.length <= 8) {
    const permutations = generatePermutations(remainingDeliveries);
    let bestRoute = [fixedFirst, ...remainingDeliveries];
    let bestScore = calculateRouteScore([fixedFirst, ...remainingDeliveries], origin, mode, vehicleCO2);
    
    for (const perm of permutations) {
      const route = [fixedFirst, ...perm];
      const score = calculateRouteScore(route, origin, mode, vehicleCO2);
      
      if (mode === 'efficiency' ? score > bestScore : score < bestScore) {
        bestScore = score;
        bestRoute = route;
      }
    }
    
    return bestRoute;
  }
  
  // For larger sets, use nearest neighbor heuristic
  return nearestNeighborOptimization(origin, fixedFirst, remainingDeliveries);
}

function calculateRouteScore(route: OrderInput[], origin: [number, number], mode: 'distance' | 'co2' | 'efficiency', vehicleCO2: number): number {
  let totalDistance = 0;
  let currentPos = origin;
  
  for (const delivery of route) {
    const distance = haversineDistance(currentPos[1], currentPos[0], delivery.coordinates[1], delivery.coordinates[0]);
    totalDistance += distance;
    currentPos = delivery.coordinates;
  }
  
  // Return to depot
  totalDistance += haversineDistance(currentPos[1], currentPos[0], origin[1], origin[0]);
  
  if (mode === 'distance') {
    return totalDistance;
  } else if (mode === 'co2') {
    return totalDistance * vehicleCO2;
  } else { // efficiency
    return route.length / totalDistance;
  }
}

function generatePermutations<T>(array: T[]): T[][] {
  if (array.length <= 1) return [array];
  
  const result: T[][] = [];
  for (let i = 0; i < array.length; i++) {
    const current = array[i];
    const remaining = array.slice(0, i).concat(array.slice(i + 1));
    const remainingPermutations = generatePermutations(remaining);
    
    for (const perm of remainingPermutations) {
      result.push([current, ...perm]);
    }
  }
  
  return result;
}

function nearestNeighborOptimization(origin: [number, number], fixedFirst: OrderInput, remaining: OrderInput[]): OrderInput[] {
  const result = [fixedFirst];
  const unvisited = [...remaining];
  let currentPos = fixedFirst.coordinates;
  
  while (unvisited.length > 0) {
    let nearestIndex = 0;
    let nearestDistance = haversineDistance(currentPos[1], currentPos[0], unvisited[0].coordinates[1], unvisited[0].coordinates[0]);
    
    for (let i = 1; i < unvisited.length; i++) {
      const distance = haversineDistance(currentPos[1], currentPos[0], unvisited[i].coordinates[1], unvisited[i].coordinates[0]);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestIndex = i;
      }
    }
    
    const nearest = unvisited.splice(nearestIndex, 1)[0];
    result.push(nearest);
    currentPos = nearest.coordinates;
  }
  
  return result;
}

function selectOptimalVehicleForRoute(deliveries: OrderInput[], availableVehicles: any[]): any {
  const totalWeight = deliveries.reduce((sum, d) => sum + d.weight_kg, 0);
  const depotLat = DEPOT_LOCATION.lat;
  const depotLng = DEPOT_LOCATION.lng;
  
  // Calculate if route is suitable for bike (all deliveries near depot)
  const avgDistance = deliveries.reduce((sum, d) => {
    return sum + haversineDistance(depotLat, depotLng, d.coordinates[1], d.coordinates[0]);
  }, 0) / deliveries.length;
  
  // Find suitable vehicle types from catalog
  let suitableTypes = VEHICLE_CATALOG.filter(vt => vt.capacity_kg >= totalWeight);
  
  // If bike range check applies
  if (suitableTypes.some(vt => vt.type === 'bike') && avgDistance > (VEHICLE_CATALOG.find(vt => vt.type === 'bike')?.max_distance_km || 15)) {
    suitableTypes = suitableTypes.filter(vt => vt.type !== 'bike');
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

    console.log('Processing', deliveries.length, 'deliveries with region-based TSP optimization');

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

    // Step 1: Sort all deliveries by timestamp
    const sortedDeliveries = sortDeliveriesByTimestamp(deliveries);
    console.log('Sorted deliveries by timestamp');
    
    // Step 2: Build routes one by one using region adjacency
    const allRouteResults = [];
    const baseDate = new Date();
    const origin: [number, number] = coordinates[0];
    let remainingDeliveries = [...sortedDeliveries];
    let routeNumber = 1;
    
    while (remainingDeliveries.length > 0) {
      // Step 3: Select earliest package as fixed first stop
      const firstPackage = remainingDeliveries[0];
      const startRegion = firstPackage.region || firstPackage.zone_name || 'Center';
      
      console.log(`\nRoute ${routeNumber}: Starting with package ${firstPackage.orderId} in region ${startRegion}`);
      
      // Step 4: Determine allowed regions
      const allowedRegions = getAllowedRegions(startRegion);
      console.log(`  Allowed regions: ${allowedRegions.join(', ')}`);
      
      // Step 5: Filter candidates by region
      const candidates = remainingDeliveries.filter(d => {
        const deliveryRegion = d.region || d.zone_name || 'Center';
        return allowedRegions.includes(deliveryRegion);
      });
      
      console.log(`  Found ${candidates.length} candidates in allowed regions`);
      
      // Step 6: Select vehicle based on capacity
      const candidatesWeight = candidates.reduce((sum, d) => sum + d.weight_kg, 0);
      let routeDeliveries = candidates;
      
      // Split by capacity if needed
      if (candidatesWeight > Math.max(...vehicles.map(v => v.capacity_kg))) {
        const maxCapacity = Math.max(...vehicles.map(v => v.capacity_kg));
        routeDeliveries = [firstPackage];
        let currentWeight = firstPackage.weight_kg;
        
        for (let i = 1; i < candidates.length; i++) {
          if (currentWeight + candidates[i].weight_kg <= maxCapacity) {
            routeDeliveries.push(candidates[i]);
            currentWeight += candidates[i].weight_kg;
          }
        }
      }
      
      const loadWeight = routeDeliveries.reduce((sum, d) => sum + d.weight_kg, 0);
      const selectedVehicle = selectOptimalVehicleForRoute(routeDeliveries, vehicles);
      console.log(`  Vehicle: ${selectedVehicle.type}, ${routeDeliveries.length} deliveries, ${loadWeight.toFixed(2)}kg`);
      
      // Step 7: Optimize route using TSP (first package is fixed)
      const [fixed, ...toOptimize] = routeDeliveries;
      const optimizedRoute = optimizeRouteWithTSP(origin, fixed, toOptimize, 'distance', selectedVehicle.co2_per_km);
      
      // Step 8: Calculate times for optimized route
      const optimizedVisits = optimizeRouteSequence(origin, optimizedRoute, baseDate);
        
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
            co2_kg: segmentDistance * selectedVehicle.co2_per_km
          });
        }

        const totalDistanceKm = cumulativeDistance;
        console.log(`  Total: ${totalDistanceKm.toFixed(2)}km, ${(cumulativeTime/60).toFixed(1)}min`);
        
        // Get Mapbox route geometry
        const coordinatesString = optimizedCoordinates.map((c: [number, number]) => `${c[0]},${c[1]}`).join(';');
        const directionsUrl = `https://api.mapbox.com/directions/v5/mapbox/driving/${coordinatesString}?geometries=geojson&access_token=${MAPBOX_TOKEN}`;

        const response = await fetch(directionsUrl);
        const data = await response.json();

        if (!data.routes || data.routes.length === 0) {
          throw new Error('No route found');
        }

        const route = data.routes[0];
        const totalCO2 = totalDistanceKm * selectedVehicle.co2_per_km;
        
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
          route_number: routeNumber,
          starting_package: firstPackage.orderId,
          allowed_regions: allowedRegions,
          vehicle: selectedVehicle,
          polyline: route.geometry.coordinates,
          visits: optimizedVisits,
          segments,
          distance_km: totalDistanceKm,
          time_minutes: cumulativeTime / 60,
          co2_kg: totalCO2,
          weight_kg: loadWeight,
          deliveries_count: optimizedVisits.length,
          efficiency: optimizedVisits.length / totalDistanceKm
        });
        
        // Remove assigned deliveries from pool
        remainingDeliveries = remainingDeliveries.filter(d => !routeDeliveries.includes(d));
        routeNumber++;
    }
    
    // Calculate totals and CO2 savings
    const totalCO2 = allRouteResults.reduce((sum, r) => sum + r.co2_kg, 0);
    const totalDistance = allRouteResults.reduce((sum, r) => sum + r.distance_km, 0);
    const totalDeliveries = allRouteResults.reduce((sum, r) => sum + r.deliveries_count, 0);
    const totalTime = allRouteResults.reduce((sum, r) => sum + r.time_minutes, 0);
    
    // Calculate CO2 savings (compare to worst case scenario with trucks)
    const worstCaseCO2 = totalDistance * 0.28; // truck emissions
    const co2Saved = worstCaseCO2 - totalCO2;
    
    const avgEfficiency = totalDeliveries / totalDistance;
    
    console.log(`\n✓ Region-based TSP optimization complete: ${allRouteResults.length} routes, ${totalDeliveries}/${deliveries.length} deliveries`);
    console.log(`  Distance: ${totalDistance.toFixed(2)}km, Time: ${totalTime.toFixed(1)}min`);
    console.log(`  CO2: ${totalCO2.toFixed(2)}kg (saved ${co2Saved.toFixed(2)}kg vs trucks)`);
    console.log(`  Efficiency: ${avgEfficiency.toFixed(2)} deliveries/km`);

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
        average_efficiency: avgEfficiency,
        optimization_mode: 'distance'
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
