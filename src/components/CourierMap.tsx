import { useEffect, useRef, useState } from 'react';
import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import * as turf from '@turf/turf';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { toast } from 'sonner';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Badge } from '@/components/ui/badge';
import { ChevronDown, Package, Leaf, Truck } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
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
  distance_km: number;
  time_minutes: number;
  co2_kg: number;
  cumulative_distance_km: number;
  cumulative_time_minutes: number;
}

interface RouteMetrics {
  distance_km: number;
  co2_kg: number;
  vehicle: Vehicle;
  route_id: string;
  segments: RouteSegment[];
  total_time_minutes: number;
  deliveries_count: number;
  skipped_deliveries: number;
}

// Ljubljana district communities - will be fetched from OpenStreetMap
const LJUBLJANA_ZONE_NAMES = [
  'Bežigrad',
  'Center',
  'Črnuče',
  'Dravlje',
  'Golovec',
  'Jarše',
  'Moste',
  'Polje',
  'Posavje',
  'Rožnik',
  'Rudnik',
  'Sostro',
  'Šentvid',
  'Šiška',
  'Šmarna gora',
  'Trnovo',
  'Vič'
];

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
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>('');
  const [routeMetrics, setRouteMetrics] = useState<RouteMetrics | null>(null);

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

    if (!selectedVehicleId) {
      toast.error('Please select a vehicle first');
      return;
    }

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
          deliveries,
          vehicleId: selectedVehicleId
        }
      });

      if (error) throw error;

      const { route, distance_km, co2_kg, vehicle, route_id, segments, total_time_minutes, deliveries_count, skipped_deliveries } = data;

      // Store metrics
      setRouteMetrics({
        distance_km,
        co2_kg,
        vehicle,
        route_id,
        segments: segments || [],
        total_time_minutes: total_time_minutes || 0,
        deliveries_count: deliveries_count || 0,
        skipped_deliveries: skipped_deliveries || 0
      });
      
      if (skipped_deliveries > 0) {
        toast.info(`Optimized route: ${deliveries_count} deliveries selected (${skipped_deliveries} outside time window)`);
      }

      // Remove existing route layer if present
      if (map.current!.getSource('route')) {
        map.current!.removeLayer('route');
        map.current!.removeSource('route');
      }

      // Add route to map
      map.current!.addSource('route', {
        type: 'geojson',
        data: {
          type: 'Feature',
          properties: {},
          geometry: route
        }
      });

      map.current!.addLayer({
        id: 'route',
        type: 'line',
        source: 'route',
        layout: {
          'line-join': 'round',
          'line-cap': 'round'
        },
        paint: {
          'line-color': '#3b82f6',
          'line-width': 4,
          'line-opacity': 0.8
        }
      });

      toast.success(`Route optimized: ${deliveries_count} stops, ${distance_km.toFixed(2)}km, ${(total_time_minutes / 60).toFixed(1)}h, ${co2_kg.toFixed(2)}kg CO₂`);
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
        
        map.current!.addSource(`zone-${zone.id}`, {
          type: 'geojson',
          data: {
            type: 'Feature',
            properties: { name: zone.name },
            geometry: {
              type: 'Polygon',
              coordinates: zone.coordinates
            }
          }
        });

        const zoneColor = ZONE_COLORS[index % ZONE_COLORS.length];

        // Zone fill
        map.current!.addLayer({
          id: `zone-fill-${zone.id}`,
          type: 'fill',
          source: `zone-${zone.id}`,
          paint: {
            'fill-color': zoneColor,
            'fill-opacity': 0.25
          }
        });

        // Zone border
        map.current!.addLayer({
          id: `zone-border-${zone.id}`,
          type: 'line',
          source: `zone-${zone.id}`,
          paint: {
            'line-color': zoneColor,
            'line-width': 2.5
          }
        });

        // Add zone label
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
      // Load high-precision zone boundaries from official data
      setZones(ljubljanaZones);
      toast.success(`Loaded ${ljubljanaZones.length} district boundaries`);
      return ljubljanaZones;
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

  const loadVehicles = async () => {
    const { data, error } = await supabase
      .from('vehicles')
      .select('*')
      .eq('available', true);
    
    if (error) {
      console.error('Failed to load vehicles:', error);
      toast.error('Failed to load vehicles');
      return;
    }

    setVehicles(data || []);
    if (data && data.length > 0) {
      setSelectedVehicleId(data[0].id);
    }
  };

  useEffect(() => {
    initializeMap();
    loadOrders();
    loadVehicles();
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

          {/* Vehicle Selection - Below Orders */}
          <Card className="absolute bottom-4 left-4 z-10 p-3 bg-background flex items-center gap-3">
            <Truck className="h-5 w-5 text-primary" />
            <Select value={selectedVehicleId} onValueChange={setSelectedVehicleId}>
              <SelectTrigger className="w-48 bg-background">
                <SelectValue placeholder="Select vehicle" />
              </SelectTrigger>
              <SelectContent className="bg-background z-50">
                {vehicles.map(vehicle => (
                  <SelectItem key={vehicle.id} value={vehicle.id}>
                    {vehicle.name} ({vehicle.capacity_kg}kg)
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Card>

          {/* Route Segments Table - Bottom Right */}
          {routeMetrics && routeMetrics.segments && routeMetrics.segments.length > 0 && (
            <Card className="absolute bottom-4 right-4 z-10 bg-background max-h-[400px] flex flex-col w-[600px]">
              <div className="p-3 border-b">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2 font-semibold text-primary text-sm">
                    <Leaf className="h-4 w-4" />
                    <span>Route Details</span>
                  </div>
                  <Badge variant="secondary" className="text-xs">{routeMetrics.deliveries_count} stops</Badge>
                </div>
                <div className="grid grid-cols-4 gap-3 text-xs">
                  <div>
                    <span className="text-muted-foreground">Vehicle:</span>
                    <p className="font-medium">{routeMetrics.vehicle.name}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Distance:</span>
                    <p className="font-medium">{routeMetrics.distance_km.toFixed(1)} km</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Time:</span>
                    <p className="font-medium">{(routeMetrics.total_time_minutes / 60).toFixed(1)}h</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">CO₂:</span>
                    <p className="font-medium text-green-600">{routeMetrics.co2_kg.toFixed(1)} kg</p>
                  </div>
                </div>
              </div>
              <ScrollArea className="flex-1">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-8 text-xs">#</TableHead>
                      <TableHead className="text-xs">From</TableHead>
                      <TableHead className="text-xs">To</TableHead>
                      <TableHead className="text-right text-xs">Dist</TableHead>
                      <TableHead className="text-right text-xs">Time</TableHead>
                      <TableHead className="text-right text-xs">CO₂</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {routeMetrics.segments.map((segment) => (
                      <TableRow key={segment.segment_number} className="text-xs">
                        <TableCell className="font-medium py-2">{segment.segment_number}</TableCell>
                        <TableCell className="max-w-[150px] truncate py-2" title={segment.from_address}>
                          {segment.from_address}
                        </TableCell>
                        <TableCell className="max-w-[150px] truncate py-2" title={segment.to_address}>
                          {segment.to_address}
                        </TableCell>
                        <TableCell className="text-right py-2">
                          {segment.distance_km.toFixed(1)}
                        </TableCell>
                        <TableCell className="text-right py-2">
                          {segment.time_minutes.toFixed(0)}'
                        </TableCell>
                        <TableCell className="text-right text-green-600 py-2">
                          {segment.co2_kg.toFixed(1)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>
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
