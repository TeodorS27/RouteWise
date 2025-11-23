import { useEffect, useRef, useState } from 'react';
import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import * as turf from '@turf/turf';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { toast } from 'sonner';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Badge } from '@/components/ui/badge';
import { ChevronDown, Package, Leaf, Truck, TrendingUp, MapPin } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { ljubljanaZones } from '@/data/ljubljanaZones';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface Order {
  orderId: string;
  weight: number;
  priority: string;
  windowStart: string;
  windowEnd: string;
  street: string;
  houseNumber: string;
  postalCode: string;
  city: string;
  fullAddress: string;
}

interface CourierStop {
  id: string;
  coordinates: [number, number];
  type: 'stop' | 'destination';
  label: string;
  orderId: string;
}

interface CourierPosition {
  coordinates: [number, number];
  heading?: number;
}

interface Zone {
  id: string;
  name: string;
  coordinates: number[][][];
}

interface Vehicle {
  id: string;
  name: string;
  type: string;
  capacity_kg: number;
  co2_per_km: number;
  available: boolean;
}

interface RouteSegment {
  segment_number: number;
  from_address: string;
  to_address: string;
  from_time?: string | null;
  to_time?: string | null;
  distance_km: number;
  time_minutes: number;
  co2_kg: number;
  cumulative_distance_km: number;
  cumulative_time_minutes: number;
}

interface RouteResult {
  route_id: string;
  time_bucket: number;
  time_bucket_label: string;
  vehicle: Vehicle;
  polyline: [number, number][];
  visits: any[];
  segments: RouteSegment[];
  distance_km: number;
  time_minutes: number;
  co2_kg: number;
  weight_kg: number;
  deliveries_count: number;
}

interface RouteMetrics {
  success: boolean;
  routes: RouteResult[];
  summary: {
    total_routes: number;
    total_deliveries: number;
    skipped_deliveries: number;
    total_distance_km: number;
    total_time_minutes: number;
    total_co2_kg: number;
    co2_saved_kg: number;
    time_buckets_used: string[];
  };
}

// Ljubljana district communities - will be fetched from OpenStreetMap
const LJUBLJANA_ZONE_NAMES = [
  'Center', 'Bežigrad', 'Vič', 'Moste', 'Šiška', 'Rožnik', 'Črnuče', 
  'Polje', 'Jarše', 'Posavje', 'Golovec', 'Rudnik', 'Trnovo', 
  'Sostro', 'Dravlje', 'Šmarna gora', 'Šentvid'
];

// Try to load zones from OSM data first, fall back to local data
const getZones = (): Zone[] => {
  try {
    const osmZones = localStorage.getItem('ljubljanaZonesOSM');
    if (osmZones) {
      const parsed = JSON.parse(osmZones);
      console.log('Using OpenStreetMap zone data');
      return parsed;
    }
  } catch (error) {
    console.error('Error loading OSM zones:', error);
  }
  console.log('Using local approximate zone data');
  return ljubljanaZones;
};

// Generate distinct colors for all zones
const ZONE_COLORS = [
  '#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', 
  '#ec4899', '#14b8a6', '#f97316', '#06b6d4', '#84cc16',
  '#a855f7', '#f43f5e', '#64748b', '#0ea5e9', '#eab308',
  '#6366f1', '#22c55e'
];

// Fixed origin point
const ORIGIN_POINT = {
  coordinates: [14.459500, 46.050519] as [number, number], // Tehnološki park 22A, Ljubljana - VERIFIED COORDINATES
  label: 'Tehnološki park 22A, 1000 Ljubljana'
};

// Mapbox token
const MAPBOX_TOKEN = 'pk.eyJ1IjoiZGVrYWxpcGEiLCJhIjoiY21pYWd1ZHNpMDk5dzJrczZ6ZGYwNHExOCJ9.J9LxCiFDjbxPqMpT9t4Z4Q';

export const CourierMap = () => {
  const mapContainer = useRef<HTMLDivElement>(null);
  const map = useRef<mapboxgl.Map | null>(null);
  const originMarker = useRef<mapboxgl.Marker | null>(null);
  const stopMarkers = useRef<mapboxgl.Marker[]>([]);
  
  const [isMapReady, setIsMapReady] = useState(false);
  const [stops, setStops] = useState<CourierStop[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [showOrderList, setShowOrderList] = useState(false);
  const [addedOrderIds, setAddedOrderIds] = useState<Set<string>>(new Set());
  const [zones, setZones] = useState<Zone[]>([]);
  const [routeMetrics, setRouteMetrics] = useState<RouteMetrics | null>(null);
  const [showRoutePlan, setShowRoutePlan] = useState(true);

  const updateStopMarkers = (sortedStops: (CourierStop & { distance: number })[]) => {
    // Remove all existing stop markers
    stopMarkers.current.forEach(marker => marker.remove());
    stopMarkers.current = [];

    // Add numbered markers for sorted stops
    sortedStops.forEach((stop, index) => {
      const stopEl = document.createElement('div');
      stopEl.style.position = 'relative';
      stopEl.style.width = '32px';
      stopEl.style.height = '32px';
      stopEl.style.borderRadius = '50%';
      stopEl.style.backgroundColor = '#3b82f6';
      stopEl.style.border = '3px solid white';
      stopEl.style.boxShadow = '0 2px 4px rgba(0,0,0,0.3)';
      stopEl.style.display = 'flex';
      stopEl.style.alignItems = 'center';
      stopEl.style.justifyContent = 'center';
      stopEl.style.fontWeight = 'bold';
      stopEl.style.fontSize = '14px';
      stopEl.style.color = 'white';
      stopEl.textContent = (index + 1).toString();
      
      const marker = new mapboxgl.Marker(stopEl)
        .setLngLat(stop.coordinates)
        .setPopup(new mapboxgl.Popup().setHTML(`<strong>Stop ${index + 1}</strong><br/>${stop.label}<br/>Distance: ${stop.distance.toFixed(2)} km`))
        .addTo(map.current!);
      
      stopMarkers.current.push(marker);
    });
  };

  const calculateRoute = async () => {
    if (!map.current || stops.length === 0) return;

    // Calculate distances from origin to each stop
    const stopsWithDistance = stops.map(stop => {
      const from = turf.point(ORIGIN_POINT.coordinates);
      const to = turf.point(stop.coordinates);
      const distance = turf.distance(from, to);
      return { ...stop, distance };
    });

    // Sort by distance (closest to furthest)
    const sortedStops = [...stopsWithDistance].sort((a, b) => a.distance - b.distance);

    // Update markers with numbers
    updateStopMarkers(sortedStops);

    // Create route coordinates: origin -> stops -> origin
    const routeCoordinates = [
      ORIGIN_POINT.coordinates,
      ...sortedStops.map(s => s.coordinates),
      ORIGIN_POINT.coordinates
    ];

    try {
      // Call backend API to calculate route with CO2 metrics
      const deliveries = sortedStops.map(stop => {
        const order = orders.find(o => o.orderId === stop.orderId);
        return {
          orderId: stop.orderId,
          address: stop.label,
          coordinates: stop.coordinates,
          weight_kg: order?.weight || 0,
          priority: order?.priority || 'standard',
          window_start: order?.windowStart || '09:00',
          window_end: order?.windowEnd || '17:00',
          zone_name: null
        };
      });

      const { data, error } = await supabase.functions.invoke('calculate-route', {
        body: {
          coordinates: routeCoordinates,
          deliveries
        }
      });

      if (error) throw error;

      setRouteMetrics(data);
      
      if (data.summary.skipped_deliveries > 0) {
        toast.info(`${data.summary.skipped_deliveries} deliveries skipped (incompatible time windows)`);
      }

      // Clear existing routes
      for (let i = 0; i < 10; i++) {
        if (map.current!.getSource(`route-${i}`)) {
          map.current!.removeLayer(`route-${i}`);
          map.current!.removeSource(`route-${i}`);
        }
      }

      // Add all routes to map with different colors
      const routeColors = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316'];
      
      data.routes.forEach((route: RouteResult, index: number) => {
        const color = routeColors[index % routeColors.length];
        
        map.current!.addSource(`route-${index}`, {
          type: 'geojson',
          data: {
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'LineString',
              coordinates: route.polyline
            }
          }
        });

        map.current!.addLayer({
          id: `route-${index}`,
          type: 'line',
          source: `route-${index}`,
          layout: {
            'line-join': 'round',
            'line-cap': 'round'
          },
          paint: {
            'line-color': color,
            'line-width': 4,
            'line-opacity': 0.7
          }
        });
      });

      toast.success(`✓ ${data.summary.total_routes} routes optimized: ${data.summary.total_deliveries} deliveries, ${data.summary.total_distance_km.toFixed(1)}km, ${data.summary.total_co2_kg.toFixed(2)}kg CO₂`);
    } catch (error) {
      console.error('Route calculation error:', error);
      toast.error('Failed to calculate route');
    }
  };

  const initializeMap = () => {
    if (!mapContainer.current) return;

    mapboxgl.accessToken = MAPBOX_TOKEN;
    
    map.current = new mapboxgl.Map({
      container: mapContainer.current,
      style: 'mapbox://styles/mapbox/light-v11', // Monochrome light style
      center: [14.9955, 46.1512], // Slovenia center
      zoom: 7.5,
      pitch: 0,
    });

    map.current.addControl(
      new mapboxgl.NavigationControl({
        visualizePitch: false,
      }),
      'top-right'
    );

    map.current.on('load', async () => {
      setIsMapReady(true);
      toast.success('Map loaded! Loading zone boundaries...');
      
      // Add traffic layer
      map.current!.addSource('mapbox-traffic', {
        type: 'vector',
        url: 'mapbox://mapbox.mapbox-traffic-v1'
      });
      
      map.current!.addLayer({
        id: 'traffic',
        type: 'line',
        source: 'mapbox-traffic',
        'source-layer': 'traffic',
        paint: {
          'line-width': 3,
          'line-color': [
            'case',
            ['==', ['get', 'congestion'], 'low'], '#10b981',      // green
            ['==', ['get', 'congestion'], 'moderate'], '#f59e0b',  // orange
            ['==', ['get', 'congestion'], 'heavy'], '#ef4444',     // red
            ['==', ['get', 'congestion'], 'severe'], '#dc2626',    // dark red
            '#9ca3af'  // gray for unknown
          ]
        }
      });
      
      // Fetch and add zone boundaries
      const fetchedZones = await fetchLjubljanaZones();
      
      fetchedZones.forEach((zone, index) => {
        if (zone.coordinates.length === 0 || zone.coordinates[0].length === 0) return;
        
        console.log(`Rendering zone ${zone.name} with ${zone.coordinates[0].length} points`);
        
        // Use proper multi-polygon with MAXIMUM precision
        // Force Mapbox to use EVERY coordinate point
        map.current!.addSource(`zone-${zone.id}`, {
          type: 'geojson',
          data: {
            type: 'Feature',
            properties: { 
              name: zone.name,
              id: zone.id
            },
            geometry: {
              type: 'Polygon',
              coordinates: zone.coordinates
            }
          },
          // CRITICAL: Maximum precision, zero simplification
          tolerance: 0,
          buffer: 0,
          lineMetrics: true,
          maxzoom: 24, // Maximum zoom level for highest precision
          generateId: true
        });

        const zoneColor = ZONE_COLORS[index % ZONE_COLORS.length];

        // Zone fill with distinct color
        map.current!.addLayer({
          id: `zone-fill-${zone.id}`,
          type: 'fill',
          source: `zone-${zone.id}`,
          paint: {
            'fill-color': zoneColor,
            'fill-opacity': 0.3,
            'fill-antialias': false // Disable antialiasing for sharper edges
          }
        });

        // Zone border - sharp, angular lines
        map.current!.addLayer({
          id: `zone-border-${zone.id}`,
          type: 'line',
          source: `zone-${zone.id}`,
          layout: {
            'line-join': 'miter', // Sharp corners, not rounded
            'line-cap': 'butt'    // Square ends, not rounded
          },
          paint: {
            'line-color': zoneColor,
            'line-width': 3,
            'line-opacity': 1
          }
        });

        // Add zone label ONLY (not affecting shape)
        const center = turf.center(turf.polygon(zone.coordinates));
        new mapboxgl.Marker({ 
          element: createZoneLabel(zone.name, zoneColor),
          anchor: 'center'
        })
          .setLngLat(center.geometry.coordinates as [number, number])
          .addTo(map.current!);
      });
      
      // Add origin marker
      const originEl = document.createElement('div');
      originEl.style.width = '30px';
      originEl.style.height = '30px';
      originEl.style.borderRadius = '50%';
      originEl.style.backgroundColor = '#10b981';
      originEl.style.border = '3px solid white';
      originEl.style.boxShadow = '0 2px 8px rgba(0,0,0,0.3)';
      
      originMarker.current = new mapboxgl.Marker(originEl)
        .setLngLat(ORIGIN_POINT.coordinates)
        .setPopup(new mapboxgl.Popup().setHTML(`<strong>Origin</strong><br/>${ORIGIN_POINT.label}`))
        .addTo(map.current!);

      // Fly to origin
      map.current!.flyTo({
        center: ORIGIN_POINT.coordinates,
        zoom: 13,
        duration: 2000
      });
    });
  };

  const createZoneLabel = (name: string, color: string) => {
    const el = document.createElement('div');
    el.className = 'zone-label';
    el.textContent = name;
    el.style.padding = '0';
    el.style.backgroundColor = 'transparent';
    el.style.border = 'none';
    el.style.borderRadius = '0';
    el.style.fontSize = '13px';
    el.style.fontWeight = '600';
    el.style.color = color;
    el.style.pointerEvents = 'none';
    el.style.whiteSpace = 'nowrap';
    el.style.letterSpacing = '0.3px';
    el.style.textShadow = '0 0 4px rgba(255,255,255,0.9), 0 0 8px rgba(255,255,255,0.7)';
    return el;
  };

  const fetchLjubljanaZones = async () => {
    try {
      // Fetch zones from edge function to get real OpenStreetMap data
      const { data, error } = await supabase.functions.invoke('fetch-ljubljana-zones');
      
      if (error) throw error;
      
      if (data.success && data.zones) {
        const zones = data.zones.map((zone: any) => ({
          id: zone.id,
          name: zone.name,
          coordinates: zone.coordinates
        }));
        
        setZones(zones);
        toast.success(`Loaded ${zones.length} district boundaries from OpenStreetMap`);
        return zones;
      }
      
      // Fallback to local data
      const loadedZones = getZones();
      setZones(loadedZones);
      toast.success(`Loaded ${loadedZones.length} district boundaries (approximate)`);
      return loadedZones;
    } catch (error) {
      console.error('Failed to load zones:', error);
      toast.error('Failed to load zone boundaries');
      return [];
    }
  };

  const loadOrders = async () => {
    try {
      // Add cache-busting parameter to ensure fresh file read
      const response = await fetch(`/orders/orders_fixed.csv?t=${Date.now()}`);
      const csvText = await response.text();
      
      const lines = csvText.split('\n').slice(1); // Skip header
      const parsedOrders: Order[] = [];
      
      for (const line of lines) {
        if (!line.trim()) continue;
        
        // Parse CSV properly handling quoted fields with commas
        const fields: string[] = [];
        let currentField = '';
        let inQuotes = false;
        
        for (let i = 0; i < line.length; i++) {
          const char = line[i];
          
          if (char === '"') {
            inQuotes = !inQuotes;
          } else if (char === ',' && !inQuotes) {
            fields.push(currentField.trim());
            currentField = '';
          } else {
            currentField += char;
          }
        }
        fields.push(currentField.trim()); // Add last field
        
        if (fields.length < 10) continue;
        
        parsedOrders.push({
          orderId: fields[0],
          weight: parseFloat(fields[1]),
          priority: fields[2],
          windowStart: fields[3],
          windowEnd: fields[4],
          street: fields[5],
          houseNumber: fields[6],
          postalCode: fields[7],
          city: fields[8],
          fullAddress: fields[9]
        });
      }
      
      setOrders(parsedOrders);
      toast.success(`Loaded ${parsedOrders.length} orders`);
    } catch (error) {
      console.error('Failed to load orders:', error);
      toast.error('Failed to load orders from CSV');
    }
  };

  const addOrderToRoute = async (order: Order) => {
    if (addedOrderIds.has(order.orderId)) {
      toast.error('Order already added to route');
      return;
    }

    try {
      // Call backend geocoding API
      const { data, error } = await supabase.functions.invoke('geocode', {
        body: { address: order.fullAddress }
      });

      if (error) throw error;
      
      if (data.features && data.features.length > 0) {
        const [lng, lat] = data.features[0].center;
        
        // Check which zone the address is in
        const point = turf.point([lng, lat]);
        let foundZone: string | null = null;
        
        for (const zone of zones) {
          if (zone.coordinates.length === 0 || zone.coordinates[0].length === 0) continue;
          const polygon = turf.polygon(zone.coordinates);
          if (turf.booleanPointInPolygon(point, polygon)) {
            foundZone = zone.name;
            break;
          }
        }
        
        // Add new stop
        const newStop: CourierStop = {
          id: Date.now().toString(),
          coordinates: [lng, lat],
          type: 'stop',
          label: order.fullAddress,
          orderId: order.orderId
        };
        
        setStops(prev => [...prev, newStop]);
        setAddedOrderIds(prev => new Set(prev).add(order.orderId));
        
        toast.success(foundZone ? `${order.orderId} added in ${foundZone} zone` : `${order.orderId} added to route`);
      } else {
        toast.error(`Address not found for ${order.orderId}`);
      }
    } catch (error) {
      console.error('Geocoding error:', error);
      toast.error(`Failed to add ${order.orderId}`);
    }
  };

  const getPriorityColor = (priority: string) => {
    switch (priority.toLowerCase()) {
      case 'express': return 'destructive';
      case 'urgent': return 'default';
      case 'standard': return 'secondary';
      default: return 'outline';
    }
  };

  useEffect(() => {
    if (isMapReady && stops.length > 0) {
      calculateRoute();
    }
  }, [stops, isMapReady]);

  useEffect(() => {
    initializeMap();
    loadOrders();
  }, []);

  return (
    <div className="h-screen w-full flex flex-col bg-background">
      {isMapReady && (
        <>
          {/* Action Buttons */}
          <div className="absolute top-4 left-4 z-10 flex gap-2">
            <Button 
              onClick={() => {
                if (map.current) {
                  map.current.flyTo({ 
                    center: ORIGIN_POINT.coordinates, 
                    zoom: 13,
                    duration: 2000
                  });
                }
              }}
              variant="outline"
            >
              View Origin
            </Button>
            <Button 
              onClick={() => {
                // Clear all stops
                stopMarkers.current.forEach(marker => marker.remove());
                stopMarkers.current = [];
                setStops([]);
                setAddedOrderIds(new Set());
                
                // Remove route layer
                if (map.current?.getSource('route')) {
                  map.current.removeLayer('route');
                  map.current.removeSource('route');
                }
                
                toast.success('All stops cleared');
              }}
              variant="secondary"
            >
              Clear Stops ({stops.length})
            </Button>
          </div>
          
          {/* Orders List */}
          <Card className="absolute top-20 left-4 z-10 w-96 max-h-[calc(100vh-24rem)] flex flex-col bg-background">
            <Button 
              onClick={() => setShowOrderList(!showOrderList)}
              variant="outline"
              className="w-full justify-between"
            >
              <div className="flex items-center gap-2">
                <Package className="h-4 w-4" />
                <span>Orders ({orders.length})</span>
              </div>
              <ChevronDown className={`h-4 w-4 transition-transform ${showOrderList ? 'rotate-180' : ''}`} />
            </Button>
            
            {showOrderList && (
              <ScrollArea className="h-[calc(100vh-12rem)]">
                <div className="p-2 space-y-2">
                  {orders.map(order => (
                    <Card 
                      key={order.orderId}
                      className={`p-3 cursor-pointer transition-colors hover:bg-accent ${
                        addedOrderIds.has(order.orderId) ? 'opacity-50 bg-muted' : ''
                      }`}
                      onClick={() => !addedOrderIds.has(order.orderId) && addOrderToRoute(order)}
                    >
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-sm">{order.orderId}</span>
                          <Badge variant={getPriorityColor(order.priority)}>
                            {order.priority}
                          </Badge>
                        </div>
                        
                        <div className="text-xs space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="text-muted-foreground">Weight:</span>
                            <span className="font-medium">{order.weight} kg</span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-muted-foreground">Window:</span>
                            <span className="font-medium">{order.windowStart} - {order.windowEnd}</span>
                          </div>
                        </div>
                        
                        <div className="text-xs text-muted-foreground border-t pt-2 mt-2">
                          {order.fullAddress}
                        </div>
                        
                        {addedOrderIds.has(order.orderId) && (
                          <div className="text-xs text-green-600 font-medium">
                            ✓ Added to route
                          </div>
                        )}
                      </div>
                    </Card>
                  ))}
                </div>
              </ScrollArea>
            )}
          </Card>


          {/* Multi-Route Optimization Panel - Bottom Right */}
          {routeMetrics && routeMetrics.routes && routeMetrics.routes.length > 0 && (
            <Card className="absolute bottom-4 right-4 z-10 bg-background/95 backdrop-blur-sm flex flex-col w-[750px] shadow-lg border">
              <Button
                onClick={() => setShowRoutePlan(!showRoutePlan)}
                variant="outline"
                className="w-full justify-between rounded-b-none"
              >
                <div className="flex items-center gap-2">
                  <Truck className="h-4 w-4" />
                  <span className="font-semibold text-sm">Optimized Multi-Route Plan</span>
                  <Badge variant="secondary">{routeMetrics.summary.total_routes} routes</Badge>
                </div>
                <ChevronDown className={`h-4 w-4 transition-transform ${showRoutePlan ? 'rotate-180' : ''}`} />
              </Button>

              {showRoutePlan && (
                <>
                  <div className="p-4 border-b space-y-3">
                    <div className="grid grid-cols-3 gap-2 text-xs">
                      <div className="p-2 bg-muted/30 rounded">
                        <span className="text-muted-foreground block mb-1">Deliveries</span>
                        <p className="font-semibold text-base">{routeMetrics.summary.total_deliveries}</p>
                      </div>
                      <div className="p-2 bg-muted/30 rounded">
                        <span className="text-muted-foreground block mb-1">Distance</span>
                        <p className="font-semibold text-base">{routeMetrics.summary.total_distance_km.toFixed(1)} km</p>
                      </div>
                      <div className="p-2 bg-muted/30 rounded">
                        <span className="text-muted-foreground block mb-1">Time</span>
                        <p className="font-semibold text-base">{(routeMetrics.summary.total_time_minutes / 60).toFixed(1)}h</p>
                      </div>
                      <div className="p-2 bg-muted/30 rounded">
                        <span className="text-muted-foreground block mb-1">CO₂</span>
                        <p className="font-semibold text-base text-amber-600">{routeMetrics.summary.total_co2_kg.toFixed(2)} kg</p>
                      </div>
                      <div className="p-2 bg-green-500/10 rounded border border-green-500/20">
                        <span className="text-muted-foreground block mb-1">Saved</span>
                        <p className="font-semibold text-base text-green-600">{routeMetrics.summary.co2_saved_kg.toFixed(2)} kg</p>
                      </div>
                      <div className="p-2 bg-muted/30 rounded">
                        <span className="text-muted-foreground block mb-1">Windows</span>
                        <p className="font-semibold text-base">{routeMetrics.summary.time_buckets_used.length}</p>
                      </div>
                    </div>
                  </div>
                  
                  <ScrollArea className="max-h-[450px]">
                    <div className="p-4 space-y-3">
                      {routeMetrics.routes.map((route, routeIndex) => {
                        const routeColors = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316'];
                        const routeColor = routeColors[routeIndex % routeColors.length];
                        
                        return (
                          <Card key={routeIndex} className="p-3 border">
                            <div className="space-y-3">
                              <div className="flex items-center justify-between pb-2 border-b">
                                <div className="flex items-center gap-2">
                                  <div 
                                    className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-semibold text-white"
                                    style={{ backgroundColor: routeColor }}
                                  >
                                    {routeIndex + 1}
                                  </div>
                                  <div>
                                    <div className="font-medium text-sm">{route.vehicle.name}</div>
                                    <div className="text-xs text-muted-foreground">{route.time_bucket_label}</div>
                                  </div>
                                </div>
                                <div className="text-right text-xs space-y-1">
                                  <div className="font-medium">{route.deliveries_count} stops</div>
                                  <div className="text-muted-foreground">{route.weight_kg.toFixed(1)}kg / {route.vehicle.capacity_kg}kg</div>
                                </div>
                              </div>

                              {/* Order Details */}
                              <div className="space-y-2">
                                <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                                  <MapPin className="h-3 w-3" />
                                  <span>Delivery Stops</span>
                                </div>
                                <ScrollArea className="max-h-[200px] border rounded-md">
                                  <div className="p-2 space-y-1">
                                    {route.visits.map((visit: any, idx: number) => (
                                      <div 
                                        key={idx}
                                        className="flex items-center justify-between p-2 hover:bg-muted/50 rounded text-xs"
                                      >
                                        <div className="flex items-center gap-2 flex-1 min-w-0">
                                          <span className="font-medium text-muted-foreground shrink-0">#{visit.sequence}</span>
                                          <span className="font-medium truncate">{visit.orderId}</span>
                                          <span className="text-muted-foreground truncate">{visit.address.split(',')[0]}</span>
                                        </div>
                                        <div className="flex items-center gap-2 shrink-0">
                                          <Badge variant={visit.priority === 'express' ? 'destructive' : 'secondary'} className="text-xs">
                                            {visit.priority}
                                          </Badge>
                                          <span className="text-muted-foreground">{visit.weight_kg.toFixed(1)}kg</span>
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                </ScrollArea>
                              </div>

                              {/* Route Segments */}
                              <div className="space-y-2">
                                <div className="text-xs font-medium text-muted-foreground">Route Segments</div>
                                <ScrollArea className="max-h-[200px] border rounded-md">
                                  <Table>
                                    <TableHeader className="sticky top-0 bg-background z-10">
                                      <TableRow>
                                        <TableHead className="text-xs h-6 py-1">#</TableHead>
                                        <TableHead className="text-xs h-6 py-1">From → To</TableHead>
                                        <TableHead className="text-xs h-6 py-1">Dist</TableHead>
                                        <TableHead className="text-xs h-6 py-1">Time</TableHead>
                                        <TableHead className="text-xs h-6 py-1">CO₂</TableHead>
                                      </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                      {route.segments.map((seg) => (
                                        <TableRow key={seg.segment_number}>
                                          <TableCell className="text-xs py-1 font-medium">{seg.segment_number}</TableCell>
                                          <TableCell className="text-xs py-1 max-w-[200px] truncate">
                                            {seg.from_address.split(',')[0]} → {seg.to_address.split(',')[0]}
                                          </TableCell>
                                          <TableCell className="text-xs py-1">{seg.distance_km.toFixed(1)}km</TableCell>
                                          <TableCell className="text-xs py-1">{seg.time_minutes.toFixed(0)}m</TableCell>
                                          <TableCell className="text-xs py-1 text-green-600">{seg.co2_kg.toFixed(2)}kg</TableCell>
                                        </TableRow>
                                      ))}
                                    </TableBody>
                                  </Table>
                                </ScrollArea>
                              </div>
                            </div>
                          </Card>
                        );
                      })}
                    </div>
                  </ScrollArea>
                </>
              )}
            </Card>
          )}
        </>
      )}
      
      <div ref={mapContainer} className="flex-1 w-full" />
      
      <style>{`
        .mapboxgl-ctrl-bottom-left,
        .mapboxgl-ctrl-bottom-right {
          display: none;
        }
      `}</style>
    </div>
  );
};
