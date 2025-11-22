import { useEffect, useRef, useState } from 'react';
import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import * as turf from '@turf/turf';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { toast } from 'sonner';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Badge } from '@/components/ui/badge';
import { ChevronDown, Package } from 'lucide-react';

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

    // Build Mapbox Directions API URL
    const coordinatesString = routeCoordinates.map(c => `${c[0]},${c[1]}`).join(';');
    const directionsUrl = `https://api.mapbox.com/directions/v5/mapbox/driving/${coordinatesString}?geometries=geojson&access_token=${MAPBOX_TOKEN}`;

    try {
      const response = await fetch(directionsUrl);
      const data = await response.json();

      if (data.routes && data.routes.length > 0) {
        const route = data.routes[0].geometry;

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

        toast.success(`Route calculated: ${sortedStops.length} stops`);
      }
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
    el.style.padding = '6px 12px';
    el.style.backgroundColor = color;
    el.style.border = 'none';
    el.style.borderRadius = '8px';
    el.style.fontSize = '11px';
    el.style.fontWeight = '700';
    el.style.color = 'white';
    el.style.pointerEvents = 'none';
    el.style.whiteSpace = 'nowrap';
    el.style.textTransform = 'uppercase';
    el.style.letterSpacing = '0.5px';
    el.style.boxShadow = '0 2px 8px rgba(0,0,0,0.15)';
    return el;
  };

  const fetchLjubljanaZones = async () => {
    // Use approximate boundaries for Ljubljana districts
    // These are based on general locations and will provide visual zones
    const approximateZones: Zone[] = [
      {
        id: 'bezigrad',
        name: 'Bežigrad',
        coordinates: [[
          [14.480, 46.060], [14.520, 46.060], [14.520, 46.080], [14.480, 46.080], [14.480, 46.060]
        ]]
      },
      {
        id: 'center',
        name: 'Center',
        coordinates: [[
          [14.500, 46.045], [14.520, 46.045], [14.520, 46.060], [14.500, 46.060], [14.500, 46.045]
        ]]
      },
      {
        id: 'crnuce',
        name: 'Črnuče',
        coordinates: [[
          [14.520, 46.080], [14.560, 46.080], [14.560, 46.110], [14.520, 46.110], [14.520, 46.080]
        ]]
      },
      {
        id: 'dravlje',
        name: 'Dravlje',
        coordinates: [[
          [14.440, 46.065], [14.480, 46.065], [14.480, 46.090], [14.440, 46.090], [14.440, 46.065]
        ]]
      },
      {
        id: 'golovec',
        name: 'Golovec',
        coordinates: [[
          [14.520, 46.035], [14.560, 46.035], [14.560, 46.055], [14.520, 46.055], [14.520, 46.035]
        ]]
      },
      {
        id: 'jarse',
        name: 'Jarše',
        coordinates: [[
          [14.530, 46.065], [14.570, 46.065], [14.570, 46.085], [14.530, 46.085], [14.530, 46.065]
        ]]
      },
      {
        id: 'moste',
        name: 'Moste',
        coordinates: [[
          [14.520, 46.055], [14.550, 46.055], [14.550, 46.070], [14.520, 46.070], [14.520, 46.055]
        ]]
      },
      {
        id: 'polje',
        name: 'Polje',
        coordinates: [[
          [14.540, 46.030], [14.575, 46.030], [14.575, 46.050], [14.540, 46.050], [14.540, 46.030]
        ]]
      },
      {
        id: 'posavje',
        name: 'Posavje',
        coordinates: [[
          [14.560, 46.020], [14.600, 46.020], [14.600, 46.040], [14.560, 46.040], [14.560, 46.020]
        ]]
      },
      {
        id: 'roznik',
        name: 'Rožnik',
        coordinates: [[
          [14.470, 46.045], [14.500, 46.045], [14.500, 46.065], [14.470, 46.065], [14.470, 46.045]
        ]]
      },
      {
        id: 'rudnik',
        name: 'Rudnik',
        coordinates: [[
          [14.460, 46.025], [14.490, 46.025], [14.490, 46.045], [14.460, 46.045], [14.460, 46.025]
        ]]
      },
      {
        id: 'sostro',
        name: 'Sostro',
        coordinates: [[
          [14.560, 46.045], [14.600, 46.045], [14.600, 46.070], [14.560, 46.070], [14.560, 46.045]
        ]]
      },
      {
        id: 'sentvid',
        name: 'Šentvid',
        coordinates: [[
          [14.440, 46.090], [14.480, 46.090], [14.480, 46.115], [14.440, 46.115], [14.440, 46.090]
        ]]
      },
      {
        id: 'siska',
        name: 'Šiška',
        coordinates: [[
          [14.460, 46.060], [14.500, 46.060], [14.500, 46.085], [14.460, 46.085], [14.460, 46.060]
        ]]
      },
      {
        id: 'smarna-gora',
        name: 'Šmarna gora',
        coordinates: [[
          [14.450, 46.110], [14.490, 46.110], [14.490, 46.135], [14.450, 46.135], [14.450, 46.110]
        ]]
      },
      {
        id: 'trnovo',
        name: 'Trnovo',
        coordinates: [[
          [14.490, 46.025], [14.520, 46.025], [14.520, 46.045], [14.490, 46.045], [14.490, 46.025]
        ]]
      },
      {
        id: 'vic',
        name: 'Vič',
        coordinates: [[
          [14.460, 46.015], [14.490, 46.015], [14.490, 46.035], [14.460, 46.035], [14.460, 46.015]
        ]]
      }
    ];
    
    setZones(approximateZones);
    toast.success('Ljubljana districts loaded');
    return approximateZones;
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
      const response = await fetch(
        `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(order.fullAddress)}.json?access_token=${MAPBOX_TOKEN}&country=SI&proximity=14.5058,46.0569`
      );
      
      const data = await response.json();
      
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
          
          <Card className="absolute top-20 left-4 z-10 w-96 max-h-[calc(100vh-8rem)] flex flex-col bg-background">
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
