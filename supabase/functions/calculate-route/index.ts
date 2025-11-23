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
const SEARCH_RADIUS_KM = 3; // 3km search radius
const TIME_WINDOW_HOURS = 2; // ±2 hours from anchor delivery

// Vehicle types with capacities
interface VehicleConfig {
  type: string;
  max_packages: number;
  capacity_kg: number;
  co2_per_km: number;
}

const VEHICLE_TYPES: VehicleConfig[] = [
  { type: 'bike', max_packages: 5, capacity_kg: 30, co2_per_km: 0.01 },
  { type: 'van', max_packages: 20, capacity_kg: 100, co2_per_km: 0.18 },
  { type: 'truck', max_packages: 50, capacity_kg: 500, co2_per_km: 0.28 }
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
  delivered?: boolean;
}

// Helper functions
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

function timeToMinutes(timeStr: string): number {
  const [hours, minutes] = timeStr.split(':').map(Number);
  return hours * 60 + minutes;
}

function isWithinTimeWindow(anchorTime: string, testTime: string): boolean {
  const anchorMinutes = timeToMinutes(anchorTime);
  const testMinutes = timeToMinutes(testTime);
  const diffMinutes = Math.abs(testMinutes - anchorMinutes);
  return diffMinutes <= TIME_WINDOW_HOURS * 60;
}

function isWithinRadius(centerCoords: [number, number], testCoords: [number, number]): boolean {
  const distance = haversineDistance(
    centerCoords[1], centerCoords[0],
    testCoords[1], testCoords[0]
  );
  return distance <= SEARCH_RADIUS_KM;
}

function findEligiblePackages(
  centerPackage: OrderInput,
  allPackages: OrderInput[],
  vehicleConfig: VehicleConfig,
  currentWeight: number,
  currentCount: number
): OrderInput[] {
  return allPackages.filter(pkg => {
    if (pkg.delivered) return false;
    if (currentCount >= vehicleConfig.max_packages) return false;
    if (currentWeight + pkg.weight_kg > vehicleConfig.capacity_kg) return false;
    if (!isWithinRadius(centerPackage.coordinates, pkg.coordinates)) return false;
    if (!isWithinTimeWindow(centerPackage.window_start, pkg.window_start)) return false;
    return true;
  });
}

function buildRouteRecursive(
  startPackage: OrderInput,
  allPackages: OrderInput[],
  vehicleConfig: VehicleConfig
): OrderInput[] {
  const route: OrderInput[] = [startPackage];
  startPackage.delivered = true;
  
  let currentWeight = startPackage.weight_kg;
  let currentCount = 1;
  let addedNewPackages = true;
  
  while (addedNewPackages) {
    addedNewPackages = false;
    
    for (const routePackage of [...route]) {
      const eligible = findEligiblePackages(
        routePackage,
        allPackages,
        vehicleConfig,
        currentWeight,
        currentCount
      );
      
      for (const pkg of eligible) {
        if (!route.includes(pkg)) {
          route.push(pkg);
          pkg.delivered = true;
          currentWeight += pkg.weight_kg;
          currentCount += 1;
          addedNewPackages = true;
          
          if (currentCount >= vehicleConfig.max_packages) {
            return route;
          }
        }
      }
    }
  }
  
  return route;
}

function calculateRouteMetrics(route: OrderInput[], origin: [number, number]): {
  totalKm: number;
  kmPerDelivery: number;
  deliveryCount: number;
} {
  let totalKm = 0;
  let currentPos = origin;
  
  for (const pkg of route) {
    const dist = haversineDistance(
      currentPos[1], currentPos[0],
      pkg.coordinates[1], pkg.coordinates[0]
    );
    totalKm += dist;
    currentPos = pkg.coordinates;
  }
  
  // Return to depot
  totalKm += haversineDistance(
    currentPos[1], currentPos[0],
    origin[1], origin[0]
  );
  
  return {
    totalKm,
    kmPerDelivery: totalKm / route.length,
    deliveryCount: route.length
  };
}

interface VehicleRouteCandidate {
  vehicleConfig: VehicleConfig;
  route: OrderInput[];
  metrics: {
    totalKm: number;
    kmPerDelivery: number;
    deliveryCount: number;
  };
}

function compareVehicleRoutes(
  startPackage: OrderInput,
  allPackages: OrderInput[],
  origin: [number, number]
): VehicleRouteCandidate {
  const candidates: VehicleRouteCandidate[] = [];
  
  for (const vehicleConfig of VEHICLE_TYPES) {
    // Create a deep copy of packages for this vehicle candidate
    const packagesCopy = allPackages.map(p => ({ ...p }));
    const startCopy = packagesCopy.find(p => p.orderId === startPackage.orderId)!;
    
    const route = buildRouteRecursive(startCopy, packagesCopy, vehicleConfig);
    const metrics = calculateRouteMetrics(route, origin);
    
    candidates.push({ vehicleConfig, route, metrics });
    
    console.log(`    ${vehicleConfig.type}: ${metrics.deliveryCount} deliveries, ${metrics.totalKm.toFixed(2)}km, ${metrics.kmPerDelivery.toFixed(2)}km/delivery`);
  }
  
  // Sort by efficiency: km per delivery (lower is better)
  candidates.sort((a, b) => {
    // Primary: km per delivery
    if (Math.abs(a.metrics.kmPerDelivery - b.metrics.kmPerDelivery) > 0.1) {
      return a.metrics.kmPerDelivery - b.metrics.kmPerDelivery;
    }
    // Secondary: total km (lower is better)
    if (Math.abs(a.metrics.totalKm - b.metrics.totalKm) > 0.5) {
      return a.metrics.totalKm - b.metrics.totalKm;
    }
    // Tertiary: delivery count (higher is better)
    return b.metrics.deliveryCount - a.metrics.deliveryCount;
  });
  
  return candidates[0];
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

    console.log('\n=== Advanced Route Optimization Starting ===');
    console.log(`Total deliveries: ${deliveries.length}`);

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    const { data: vehicles, error: vehiclesError } = await supabase
      .from('vehicles')
      .select('*')
      .eq('available', true);
    
    if (vehiclesError || !vehicles || vehicles.length === 0) {
      throw new Error('No vehicles available');
    }

    const origin: [number, number] = coordinates[0];
    const allPackages: OrderInput[] = deliveries.map((d: any) => ({
      ...d,
      delivered: false
    }));

    // Sort by urgent flag, then by scheduled delivery time
    allPackages.sort((a, b) => {
      const aUrgent = a.priority.toLowerCase() === 'urgent' || a.priority.toLowerCase() === 'express';
      const bUrgent = b.priority.toLowerCase() === 'urgent' || b.priority.toLowerCase() === 'express';
      
      if (aUrgent !== bUrgent) return bUrgent ? 1 : -1;
      
      return timeToMinutes(a.window_start) - timeToMinutes(b.window_start);
    });

    const allRouteResults = [];
    let routeNumber = 0;

    console.log('\n--- Processing URGENT deliveries first ---');
    
    while (allPackages.some(p => !p.delivered)) {
      const nextPackage = allPackages.find(p => !p.delivered);
      if (!nextPackage) break;

      routeNumber++;
      const isUrgent = nextPackage.priority.toLowerCase() === 'urgent' || nextPackage.priority.toLowerCase() === 'express';
      
      console.log(`\nRoute #${routeNumber}: Starting from ${isUrgent ? 'URGENT' : 'standard'} package ${nextPackage.orderId}`);
      console.log(`  Location: ${nextPackage.address}`);
      console.log(`  Time window: ${nextPackage.window_start} - ${nextPackage.window_end}`);
      console.log(`  Weight: ${nextPackage.weight_kg}kg`);
      
      console.log(`  Comparing vehicle types:`);
      const bestCandidate = compareVehicleRoutes(nextPackage, allPackages, origin);
      
      console.log(`  ✓ Selected: ${bestCandidate.vehicleConfig.type.toUpperCase()}`);
      console.log(`  ✓ Deliveries: ${bestCandidate.metrics.deliveryCount}`);
      console.log(`  ✓ Total distance: ${bestCandidate.metrics.totalKm.toFixed(2)}km`);
      console.log(`  ✓ Efficiency: ${bestCandidate.metrics.kmPerDelivery.toFixed(2)}km per delivery`);

      // Mark packages as delivered in the main array
      for (const pkg of bestCandidate.route) {
        const original = allPackages.find(p => p.orderId === pkg.orderId);
        if (original) original.delivered = true;
      }

      // Build route for Mapbox
      const routeCoordinates = [
        origin,
        ...bestCandidate.route.map(p => p.coordinates),
        origin
      ];

      let route;
      if (routeCoordinates.length <= 25) {
        const coordinatesString = routeCoordinates.map((c: [number, number]) => `${c[0]},${c[1]}`).join(';');
        const directionsUrl = `https://api.mapbox.com/directions/v5/mapbox/driving/${coordinatesString}?geometries=geojson&access_token=${MAPBOX_TOKEN}`;

        const response = await fetch(directionsUrl);
        const data = await response.json();

        if (!data.routes || data.routes.length === 0) {
          console.log(`  Using simplified geometry (Mapbox returned no routes)`);
          route = {
            geometry: {
              type: 'LineString',
              coordinates: routeCoordinates
            },
            distance: bestCandidate.metrics.totalKm * 1000,
            duration: (bestCandidate.metrics.totalKm / AVERAGE_SPEED_KMH) * 3600
          };
        } else {
          route = data.routes[0];
        }
      } else {
        console.log(`  Using simplified geometry (${routeCoordinates.length} waypoints exceeds Mapbox limit)`);
        route = {
          geometry: {
            type: 'LineString',
            coordinates: routeCoordinates
          },
          distance: bestCandidate.metrics.totalKm * 1000,
          duration: (bestCandidate.metrics.totalKm / AVERAGE_SPEED_KMH) * 3600
        };
      }

      // Find matching vehicle from database
      const dbVehicle = vehicles.find(v => v.type === bestCandidate.vehicleConfig.type) || vehicles[0];
      const totalWeight = bestCandidate.route.reduce((sum, p) => sum + p.weight_kg, 0);
      const totalCO2 = bestCandidate.metrics.totalKm * bestCandidate.vehicleConfig.co2_per_km;

      // Save to database
      const { data: routeData, error: routeError } = await supabase
        .from('routes')
        .insert({
          vehicle_id: dbVehicle.id,
          total_distance_km: bestCandidate.metrics.totalKm,
          total_co2_kg: totalCO2,
          total_weight_kg: totalWeight,
          status: 'pending'
        })
        .select()
        .single();

      if (routeError) {
        console.error('Error saving route:', routeError);
        throw routeError;
      }

      // Save deliveries
      const deliveryRecords = bestCandidate.route.map((pkg, idx) => ({
        route_id: routeData.id,
        order_id: pkg.orderId,
        address: pkg.address,
        latitude: pkg.coordinates[1],
        longitude: pkg.coordinates[0],
        weight_kg: pkg.weight_kg,
        priority: pkg.priority,
        window_start: pkg.window_start,
        window_end: pkg.window_end,
        zone_name: pkg.zone_name,
        sequence_number: idx + 1
      }));

      const { error: deliveriesError } = await supabase
        .from('deliveries')
        .insert(deliveryRecords);

      if (deliveriesError) {
        console.error('Error saving deliveries:', deliveriesError);
        throw deliveriesError;
      }

      // Build visits array with sequence information
      const visits = bestCandidate.route.map((pkg, idx) => ({
        orderId: pkg.orderId,
        address: pkg.address,
        coordinates: pkg.coordinates,
        weight_kg: pkg.weight_kg,
        priority: pkg.priority,
        window_start: pkg.window_start,
        window_end: pkg.window_end,
        zone_name: pkg.zone_name,
        sequence: idx + 1,
        service_duration_minutes: pkg.service_duration_minutes || 5
      }));

      allRouteResults.push({
        route_id: routeData.id,
        vehicle: dbVehicle,
        vehicle_type: bestCandidate.vehicleConfig.type,
        polyline: route.geometry.coordinates,
        visits: visits,
        distance_km: bestCandidate.metrics.totalKm,
        time_minutes: (bestCandidate.metrics.totalKm / AVERAGE_SPEED_KMH) * 60,
        co2_kg: totalCO2,
        weight_kg: totalWeight,
        deliveries_count: bestCandidate.metrics.deliveryCount,
        km_per_delivery: bestCandidate.metrics.kmPerDelivery,
        packages: bestCandidate.route.map(p => p.orderId),
        time_window_summary: `${nextPackage.window_start} - ${nextPackage.window_end}`,
        is_urgent: isUrgent
      });
    }

    // Calculate totals
    const totalCO2 = allRouteResults.reduce((sum, r) => sum + r.co2_kg, 0);
    const totalDistance = allRouteResults.reduce((sum, r) => sum + r.distance_km, 0);
    const totalDeliveries = allRouteResults.reduce((sum, r) => sum + r.deliveries_count, 0);
    const worstCaseCO2 = totalDistance * 0.28;
    const co2Saved = worstCaseCO2 - totalCO2;

    console.log('\n=== Optimization Complete ===');
    console.log(`✓ Created ${allRouteResults.length} optimized routes`);
    console.log(`✓ Delivered ${totalDeliveries}/${deliveries.length} packages`);
    console.log(`✓ Total distance: ${totalDistance.toFixed(2)}km`);
    console.log(`✓ CO2 emissions: ${totalCO2.toFixed(2)}kg (saved ${co2Saved.toFixed(2)}kg vs all trucks)`);
    console.log(`✓ Average efficiency: ${(totalDistance / totalDeliveries).toFixed(2)}km per delivery`);

    return new Response(JSON.stringify({
      success: true,
      routes: allRouteResults,
      summary: {
        total_routes: allRouteResults.length,
        total_deliveries: totalDeliveries,
        total_distance_km: totalDistance,
        total_time_minutes: (totalDistance / AVERAGE_SPEED_KMH) * 60,
        total_co2_kg: totalCO2,
        co2_saved_kg: co2Saved,
        avg_km_per_delivery: totalDistance / totalDeliveries
      }
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (error) {
    console.error('Route optimization error:', error);
    return new Response(JSON.stringify({ 
      error: error instanceof Error ? error.message : 'Unknown error',
      success: false 
    }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
