import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const EARTH_RADIUS_KM = 6371.0088;
const DEPOT_LOCATION = { lat: 46.050519, lng: 14.459500, name: 'Tehnološki park 22A, 1000 Ljubljana' };
const AVERAGE_SPEED_KMH = 40;
const SAFETY_BUFFER_MINUTES = 20;
const DELIVERY_TIME_MINUTES = 5;

interface OrderInput {
  orderId: string;
  address: string;
  coordinates: [number, number];
  weight_kg: number;
  priority: string;
  window_start: string;
  window_end: string;
  zone_name?: string;
}

interface RoutePackage extends OrderInput {
  sequence: number;
  arrival_time: string;
  departure_time: string;
}

function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c * 1.3; // Factor for non-straight roads
}

function toRadians(degrees: number): number {
  return degrees * (Math.PI / 180);
}

function calculateAngle(fromLat: number, fromLng: number, toLat: number, toLng: number): number {
  const dLng = toRadians(toLng - fromLng);
  const lat1 = toRadians(fromLat);
  const lat2 = toRadians(toLat);
  
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  
  let angle = Math.atan2(y, x) * (180 / Math.PI);
  angle = (angle + 360) % 360; // Normalize to 0-360
  return angle;
}

function timeToMinutes(timeStr: string): number {
  const [hours, minutes] = timeStr.split(':').map(Number);
  return hours * 60 + minutes;
}

function minutesToTime(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const mins = Math.floor(minutes % 60);
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

function getPriorityScore(priority: string): number {
  const scores: { [key: string]: number } = { urgent: 3, express: 2, normal: 1, standard: 1 };
  return scores[priority.toLowerCase()] || 1;
}

function isInClockwiseSector(angle: number, lastAngle: number, sectorSize: number = 45): boolean {
  const nextSectorStart = (lastAngle + 10) % 360;
  const nextSectorEnd = (lastAngle + sectorSize) % 360;
  
  if (nextSectorStart < nextSectorEnd) {
    return angle >= nextSectorStart && angle <= nextSectorEnd;
  } else {
    return angle >= nextSectorStart || angle <= nextSectorEnd;
  }
}

function selectFinalDestination(
  availablePackages: OrderInput[],
  lastRouteAngle: number,
  currentTime: number
): OrderInput | null {
  const candidates = availablePackages.map(pkg => {
    const distance = haversineDistance(
      DEPOT_LOCATION.lat,
      DEPOT_LOCATION.lng,
      pkg.coordinates[1],
      pkg.coordinates[0]
    );
    
    const travelMinutes = (distance / AVERAGE_SPEED_KMH) * 60;
    const windowEndMinutes = timeToMinutes(pkg.window_end);
    const arrivalTime = currentTime + travelMinutes + DELIVERY_TIME_MINUTES;
    const deadline = windowEndMinutes - SAFETY_BUFFER_MINUTES;
    
    const angle = calculateAngle(
      DEPOT_LOCATION.lat,
      DEPOT_LOCATION.lng,
      pkg.coordinates[1],
      pkg.coordinates[0]
    );
    
    const isReachable = arrivalTime <= deadline;
    const priorityScore = getPriorityScore(pkg.priority);
    const inSector = lastRouteAngle === -1 || isInClockwiseSector(angle, lastRouteAngle);
    
    return {
      package: pkg,
      distance,
      angle,
      deadline,
      arrivalTime,
      isReachable,
      inSector,
      priorityScore,
      urgencyScore: priorityScore * 1000 + (1000 - windowEndMinutes) + distance
    };
  });
  
  const viable = candidates.filter(c => c.isReachable && c.inSector);
  
  if (viable.length === 0) {
    const anyReachable = candidates.filter(c => c.isReachable);
    if (anyReachable.length === 0) return null;
    
    anyReachable.sort((a, b) => b.urgencyScore - a.urgencyScore);
    return anyReachable[0].package;
  }
  
  viable.sort((a, b) => b.urgencyScore - a.urgencyScore);
  return viable[0].package;
}

function buildRouteBackwards(
  finalDestination: OrderInput,
  availablePackages: OrderInput[],
  currentTime: number,
  vehicleCapacity: number,
  vehicleType?: string,
  maxTimeMinutes: number = 120
): OrderInput[] {
  const route: OrderInput[] = [finalDestination];
  let routeWeight = finalDestination.weight_kg;
  
  const finalDistance = haversineDistance(
    DEPOT_LOCATION.lat,
    DEPOT_LOCATION.lng,
    finalDestination.coordinates[1],
    finalDestination.coordinates[0]
  );
  
  // Calculate round trip time to final destination
  const finalRoundTripMinutes = (finalDistance / AVERAGE_SPEED_KMH) * 60 * 2 + DELIVERY_TIME_MINUTES;
  
  // Reserve time for the final destination trip - only use 60% of remaining time for additional stops
  const timeForAdditionalStops = (maxTimeMinutes - finalRoundTripMinutes) * 0.6;
  
  if (timeForAdditionalStops < 15) {
    console.log(`  No time for additional stops (${timeForAdditionalStops.toFixed(0)} min remaining), route has only final destination`);
    return route;
  }
  
  // Limit to 3-6 stops per route for manageable delivery runs
  const maxStops = vehicleType === 'bike' ? 3 : (vehicleType === 'electric_van' || vehicleType === 'van') ? 5 : 6;
  
  // CRITICAL: Filter out the final destination from candidates to avoid duplicates
  const candidatePackages = availablePackages.filter(pkg => pkg.orderId !== finalDestination.orderId);
  
  const candidates = candidatePackages.map(pkg => {
    if (routeWeight + pkg.weight_kg > vehicleCapacity) {
      return { package: pkg, efficiency: -1, timeCost: 999 };
    }
    
    // Check 15km radius rule for bikes
    if (vehicleType === 'bike') {
      const distanceFromDepot = haversineDistance(
        DEPOT_LOCATION.lat,
        DEPOT_LOCATION.lng,
        pkg.coordinates[1],
        pkg.coordinates[0]
      );
      
      if (distanceFromDepot > 15) {
        return { package: pkg, efficiency: -1, timeCost: 999 };
      }
    }
    
    // Calculate if this package is roughly "on the way" to final destination
    const distanceToPackage = haversineDistance(
      DEPOT_LOCATION.lat,
      DEPOT_LOCATION.lng,
      pkg.coordinates[1],
      pkg.coordinates[0]
    );
    
    const packageToFinal = haversineDistance(
      pkg.coordinates[1],
      pkg.coordinates[0],
      finalDestination.coordinates[1],
      finalDestination.coordinates[0]
    );
    
    // Detour cost - should be small if package is on the way
    const detourDistance = distanceToPackage + packageToFinal - finalDistance;
    const timeCost = (detourDistance / AVERAGE_SPEED_KMH) * 60 + DELIVERY_TIME_MINUTES;
    
    // Reject packages that add too much detour time
    if (timeCost > timeForAdditionalStops / 2) {
      return { package: pkg, efficiency: -1, timeCost };
    }
    
    const priorityScore = getPriorityScore(pkg.priority);
    const efficiency = (priorityScore * 100) / (timeCost + 1);
    
    return { package: pkg, efficiency, timeCost };
  });
  
  const sorted = candidates
    .filter(c => c.efficiency > 0)
    .sort((a, b) => b.efficiency - a.efficiency)
    .slice(0, maxStops - 1); // Limit candidates to max stops minus final destination
  
  let usedTime = 0;
  const addedOrderIds = new Set([finalDestination.orderId]); // Track added orders to prevent duplicates
  
  for (const candidate of sorted) {
    if (route.length >= maxStops) break;
    
    // CRITICAL: Skip if this order is already in the route
    if (addedOrderIds.has(candidate.package.orderId)) {
      console.log(`  Skipping duplicate order ${candidate.package.orderId}`);
      continue;
    }
    
    const timeCost = candidate.timeCost || 0;
    if (usedTime + timeCost <= timeForAdditionalStops && 
        routeWeight + candidate.package.weight_kg <= vehicleCapacity) {
      route.unshift(candidate.package);
      addedOrderIds.add(candidate.package.orderId);
      routeWeight += candidate.package.weight_kg;
      usedTime += timeCost;
    }
  }
  
  const estimatedTotalTime = finalRoundTripMinutes + usedTime;
  console.log(`  Built route with ${route.length} stops (estimated: ${estimatedTotalTime.toFixed(0)} min of ${maxTimeMinutes} min available)`);
  
  return route;
}

function optimizeStopOrder(stops: OrderInput[], currentTime: number): RoutePackage[] {
  const optimized: RoutePackage[] = [];
  let time = currentTime;
  let currentPos: [number, number] = [DEPOT_LOCATION.lng, DEPOT_LOCATION.lat];
  
  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i];
    const distance = haversineDistance(
      currentPos[1],
      currentPos[0],
      stop.coordinates[1],
      stop.coordinates[0]
    );
    
    const travelMinutes = (distance / AVERAGE_SPEED_KMH) * 60;
    time += travelMinutes;
    
    const windowStart = timeToMinutes(stop.window_start);
    if (time < windowStart) {
      time = windowStart;
    }
    
    const arrivalTime = new Date();
    arrivalTime.setHours(Math.floor(time / 60), Math.floor(time % 60), 0, 0);
    
    const departureTime = new Date(arrivalTime.getTime() + DELIVERY_TIME_MINUTES * 60 * 1000);
    
    optimized.push({
      ...stop,
      sequence: i + 1,
      arrival_time: arrivalTime.toISOString(),
      departure_time: departureTime.toISOString()
    });
    
    time += DELIVERY_TIME_MINUTES;
    currentPos = stop.coordinates;
  }
  
  return optimized;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { deliveries, timeWindow } = await req.json();
    const MAPBOX_TOKEN = Deno.env.get('MAPBOX_API_KEY');

    if (!MAPBOX_TOKEN) {
      throw new Error('MAPBOX_API_KEY not configured');
    }

    // Parse time window (e.g., "08:00-10:00")
    const [startTimeStr, endTimeStr] = timeWindow.split('-');
    const windowStartMinutes = timeToMinutes(startTimeStr);
    const windowEndMinutes = timeToMinutes(endTimeStr);
    const windowDurationMinutes = windowEndMinutes - windowStartMinutes;
    
    console.log(`Auto-optimizing ${deliveries.length} deliveries for window ${timeWindow} (${windowDurationMinutes} minutes)`);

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

    const allRoutes = [];
    let availablePackages = [...deliveries];
    let lastRouteAngle = -1;
    let routeCount = 0;
    let vehicleIndex = 0;

    while (availablePackages.length > 0 && vehicleIndex < vehicles.length) {
      const currentVehicle = vehicles[vehicleIndex];
      console.log(`\nRoute ${routeCount + 1} (Vehicle: ${currentVehicle.name}): ${availablePackages.length} packages remaining`);
      
      const finalDestination = selectFinalDestination(availablePackages, lastRouteAngle, windowStartMinutes);
      
      if (!finalDestination) {
        console.log('No more reachable packages in this sector');
        vehicleIndex++;
        if (vehicleIndex >= vehicles.length) {
          // Reset to first vehicle and try different sector
          vehicleIndex = 0;
          lastRouteAngle = (lastRouteAngle + 90) % 360;
        }
        continue;
      }
      
      console.log(`  Final destination: ${finalDestination.address} (${finalDestination.priority})`);
      
      // Check if bike can handle this route (15km radius rule)
      if (currentVehicle.type === 'bike') {
        const distanceToFinal = haversineDistance(
          DEPOT_LOCATION.lat,
          DEPOT_LOCATION.lng,
          finalDestination.coordinates[1],
          finalDestination.coordinates[0]
        );
        
        if (distanceToFinal > 15) {
          console.log(`  Package is ${distanceToFinal.toFixed(1)}km away, exceeds bike 15km radius - skipping to next vehicle`);
          vehicleIndex++;
          if (vehicleIndex >= vehicles.length) {
            vehicleIndex = 0;
            lastRouteAngle = (lastRouteAngle + 90) % 360;
          }
          continue;
        }
      }
      
      const routeStops = buildRouteBackwards(finalDestination, availablePackages, windowStartMinutes, currentVehicle.capacity_kg, currentVehicle.type, windowDurationMinutes);
      
      console.log(`  Built route with ${routeStops.length} stops`);
      
      const optimizedStops = optimizeStopOrder(routeStops, windowStartMinutes);
      
      const totalWeight = optimizedStops.reduce((sum, s) => sum + s.weight_kg, 0);
      
      const coordinates = [
        [DEPOT_LOCATION.lng, DEPOT_LOCATION.lat],
        ...optimizedStops.map(s => s.coordinates),
        [DEPOT_LOCATION.lng, DEPOT_LOCATION.lat]
      ];
      
      // Get actual road routing from Mapbox - ALWAYS prioritize Mapbox
      let totalDistance = 0;
      let totalTime = 0;
      let routePolyline = coordinates;
      let usingMapbox = false;
      
      // ALWAYS attempt Mapbox routing first, regardless of waypoint count
      const coordinatesString = coordinates.map(c => `${c[0]},${c[1]}`).join(';');
      const directionsUrl = `https://api.mapbox.com/directions/v5/mapbox/driving/${coordinatesString}?geometries=geojson&access_token=${MAPBOX_TOKEN}`;

      try {
        console.log(`  Requesting Mapbox routing for ${coordinates.length} waypoints...`);
        const response = await fetch(directionsUrl);
        
        if (!response.ok) {
          throw new Error(`Mapbox API error: ${response.status} ${response.statusText}`);
        }
        
        const data = await response.json();

        if (data.routes && data.routes.length > 0) {
          const route = data.routes[0];
          routePolyline = route.geometry.coordinates;
          totalDistance = route.distance / 1000; // Convert meters to km
          totalTime = (route.duration / 60) + (optimizedStops.length * DELIVERY_TIME_MINUTES); // Convert seconds to minutes, add delivery time
          usingMapbox = true;
          console.log(`  ✓ Mapbox routing successful: ${totalDistance.toFixed(2)}km, ${totalTime.toFixed(0)} min`);
        } else if (data.message) {
          throw new Error(`Mapbox error: ${data.message}`);
        } else {
          throw new Error('No route found from Mapbox');
        }
      } catch (error) {
        console.error(`  ✗ Mapbox routing failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
        console.error('  Falling back to Haversine estimation (distances will be less accurate)');
        
        // Fallback to Haversine distance only if Mapbox completely fails
        for (let i = 0; i < coordinates.length - 1; i++) {
          totalDistance += haversineDistance(
            coordinates[i][1],
            coordinates[i][0],
            coordinates[i + 1][1],
            coordinates[i + 1][0]
          );
        }
        totalTime = (totalDistance / AVERAGE_SPEED_KMH) * 60 + (optimizedStops.length * DELIVERY_TIME_MINUTES);
        console.log(`  Estimated: ${totalDistance.toFixed(2)}km, ${totalTime.toFixed(0)} min (Haversine × 1.3)`);
      }
      
      const totalCO2 = totalDistance * (currentVehicle.co2_per_km / 1000);
      
      // Calculate detailed segments
      const segments: any[] = [];
      let cumulativeDistance = 0;
      let cumulativeTime = 0;
      
      for (let i = 0; i < coordinates.length - 1; i++) {
        const [lon1, lat1] = coordinates[i];
        const [lon2, lat2] = coordinates[i + 1];
        const segmentDistance = haversineDistance(lat1, lon1, lat2, lon2);
        const segmentTime = (segmentDistance / AVERAGE_SPEED_KMH) * 60; // minutes
        
        cumulativeDistance += segmentDistance;
        cumulativeTime += segmentTime;
        
        let fromAddress = DEPOT_LOCATION.name;
        let toAddress = DEPOT_LOCATION.name;
        let fromTime = null;
        let toTime = null;
        
        if (i > 0) {
          fromAddress = optimizedStops[i - 1].address;
          fromTime = optimizedStops[i - 1].departure_time;
        }
        if (i < optimizedStops.length) {
          toAddress = optimizedStops[i].address;
          toTime = optimizedStops[i].arrival_time;
        }
        
        segments.push({
          segment_number: i + 1,
          from_address: fromAddress,
          to_address: toAddress,
          from_time: fromTime,
          to_time: toTime,
          distance_km: segmentDistance,
          time_minutes: segmentTime,
          cumulative_distance_km: cumulativeDistance,
          cumulative_time_minutes: cumulativeTime,
          co2_kg: segmentDistance * (currentVehicle.co2_per_km / 1000)
        });
      }
      
      // Check if route can be completed within time window
      if (totalTime > windowDurationMinutes) {
        console.log(`  Route exceeds time window (${totalTime.toFixed(0)} > ${windowDurationMinutes} minutes), moving to next vehicle`);
        vehicleIndex++;
        if (vehicleIndex >= vehicles.length) {
          console.log('All vehicles exhausted for this time window');
          break;
        }
        continue;
      }
      
      const { data: routeData, error: routeError } = await supabase
        .from('routes')
        .insert({
          vehicle_id: currentVehicle.id,
          total_distance_km: totalDistance,
          total_co2_kg: totalCO2,
          total_weight_kg: totalWeight,
          status: 'pending'
        })
        .select()
        .single();

      if (routeError) throw routeError;

      const deliveryRecords = optimizedStops.map((s) => ({
        route_id: routeData.id,
        order_id: s.orderId,
        address: s.address,
        latitude: s.coordinates[1],
        longitude: s.coordinates[0],
        weight_kg: s.weight_kg,
        priority: s.priority,
        window_start: s.window_start,
        window_end: s.window_end,
        zone_name: s.zone_name,
        sequence_number: s.sequence
      }));

      const { error: deliveriesError } = await supabase
        .from('deliveries')
        .insert(deliveryRecords);

      if (deliveriesError) throw deliveriesError;

      allRoutes.push({
        route_id: routeData.id,
        vehicle: currentVehicle,
        polyline: routePolyline,
        visits: optimizedStops,
        segments: segments,
        distance_km: totalDistance,
        time_minutes: totalTime,
        co2_kg: totalCO2,
        weight_kg: totalWeight,
        deliveries_count: optimizedStops.length
      });
      
      lastRouteAngle = calculateAngle(
        DEPOT_LOCATION.lat,
        DEPOT_LOCATION.lng,
        finalDestination.coordinates[1],
        finalDestination.coordinates[0]
      );
      
      availablePackages = availablePackages.filter(
        p => !routeStops.some(s => s.orderId === p.orderId)
      );
      
      routeCount++;
      vehicleIndex++;
      
      // If we've used all vehicles, reset to use them again for next routes
      if (vehicleIndex >= vehicles.length && availablePackages.length > 0) {
        vehicleIndex = 0;
      }
    }

    const totalCO2 = allRoutes.reduce((sum, r) => sum + r.co2_kg, 0);
    const totalDistance = allRoutes.reduce((sum, r) => sum + r.distance_km, 0);
    const totalDeliveries = allRoutes.reduce((sum, r) => sum + r.deliveries_count, 0);
    const worstCaseCO2 = totalDistance * 0.28;
    
    console.log(`\n✓ Auto-optimization complete: ${allRoutes.length} routes, ${totalDeliveries}/${deliveries.length} deliveries`);
    console.log(`  CO2: ${totalCO2.toFixed(2)}kg (saved ${(worstCaseCO2 - totalCO2).toFixed(2)}kg)`);

    return new Response(JSON.stringify({
      success: true,
      routes: allRoutes,
      summary: {
        total_routes: allRoutes.length,
        total_deliveries: totalDeliveries,
        skipped_deliveries: deliveries.length - totalDeliveries,
        total_distance_km: totalDistance,
        total_time_minutes: allRoutes.reduce((sum, r) => sum + r.time_minutes, 0),
        total_co2_kg: totalCO2,
        co2_saved_kg: worstCaseCO2 - totalCO2,
        time_buckets_used: []
      }
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Auto-optimization error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
