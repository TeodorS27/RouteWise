import { useEffect, useRef, useState } from 'react';
import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { toast } from 'sonner';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Badge } from '@/components/ui/badge';
import { ChevronDown, ChevronUp, Package, Truck, TrendingUp, MapPin, Moon, Sun } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import type { RouteOrder } from '@/types/routePlan';
import { useTheme } from 'next-themes';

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
  latitude?: number;
  longitude?: number;
  coordinates?: [number, number];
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

// Fixed origin point
const ORIGIN_POINT = {
  coordinates: [14.459500, 46.050519] as [number, number],
  label: 'Tehnološki park 22A, 1000 Ljubljana'
};

// Mapbox token
const MAPBOX_TOKEN = 'pk.eyJ1IjoiZGVrYWxpcGEiLCJhIjoiY21pYWd1ZHNpMDk5dzJrczZ6ZGYwNHExOCJ9.J9LxCiFDjbxPqMpT9t4Z4Q';

export const CourierMap = () => {
  const mapContainer = useRef<HTMLDivElement>(null);
  const map = useRef<mapboxgl.Map | null>(null);
  const originMarker = useRef<mapboxgl.Marker | null>(null);
  const stopMarkers = useRef<mapboxgl.Marker[]>([]);
  const { theme, setTheme } = useTheme();
  
  const [isMapReady, setIsMapReady] = useState(false);
  const [orders, setOrders] = useState<Order[]>([]);
  const [selectedOrderIds, setSelectedOrderIds] = useState<Set<string>>(new Set());
  const [isOrdersOpen, setIsOrdersOpen] = useState(false);
  const [routeMetrics, setRouteMetrics] = useState<RouteMetrics | null>(null);
  const [selectedTimeWindow, setSelectedTimeWindow] = useState<string>('08:00-10:00');

  const loadOrders = async () => {
    try {
      const response = await fetch(`/orders/orders_with_coordinates.csv?t=${Date.now()}`);
      const csvText = await response.text();
      
      const lines = csvText.split('\n').slice(1); // Skip header
      const parsedOrders: Order[] = [];
      
      for (const line of lines) {
        if (!line.trim()) continue;
        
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
        fields.push(currentField.trim());
        
        if (fields.length < 12) continue;
        
        const lat = parseFloat(fields[10]);
        const lng = parseFloat(fields[11]);
        
        if (isNaN(lat) || isNaN(lng)) continue;
        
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
          fullAddress: fields[9],
          latitude: lat,
          longitude: lng,
          coordinates: [lng, lat]
        });
      }
      
      setOrders(parsedOrders);
      toast.success(`Loaded ${parsedOrders.length} orders with coordinates`);
    } catch (error) {
      console.error('Failed to load orders:', error);
      toast.error('Failed to load orders from CSV');
    }
  };

  const toggleOrderSelection = (orderId: string) => {
    setSelectedOrderIds(prev => {
      const newSet = new Set(prev);
      if (newSet.has(orderId)) {
        newSet.delete(orderId);
      } else {
        newSet.add(orderId);
      }
      return newSet;
    });
  };

  const toggleSelectAll = () => {
    if (selectedOrderIds.size === orders.length) {
      setSelectedOrderIds(new Set());
    } else {
      setSelectedOrderIds(new Set(orders.map(o => o.orderId)));
    }
  };

  const autoOptimizeOrders = async () => {
    // Clear selected orders
    setSelectedOrderIds(new Set());
    
    // Collapse Orders on auto-optimize
    setIsOrdersOpen(false);
    
    if (orders.length === 0) {
      toast.error("No orders available to optimize");
      return;
    }

    try {
      // Parse the selected time window
      const [windowStartHour] = selectedTimeWindow.split('-')[0].split(':').map(Number);
      const windowEndHour = windowStartHour + 2;
      
      // Filter orders by time window
      const filteredOrders = orders.filter(order => {
        if (!order.windowStart) return false;
        
        // Parse the order's windowStart time (format: HH:MM)
        const [orderHour] = order.windowStart.split(':').map(Number);
        
        // Check if order falls within the selected time window
        return orderHour >= windowStartHour && orderHour < windowEndHour;
      });
      
      if (filteredOrders.length === 0) {
        toast.error(`No orders found in time window ${selectedTimeWindow}`);
        return;
      }
      
      toast.info(`Auto-optimizing ${filteredOrders.length} orders in ${selectedTimeWindow} window...`);
      
      const deliveries = filteredOrders
        .filter(o => o.coordinates)
        .map(order => ({
          orderId: order.orderId,
          address: order.fullAddress,
          coordinates: order.coordinates!,
          weight_kg: order.weight,
          priority: order.priority,
          window_start: order.windowStart,
          window_end: order.windowEnd
        }));

      const { data, error } = await supabase.functions.invoke('auto-optimize-routes', {
        body: { 
          deliveries,
          timeWindow: selectedTimeWindow
        }
      });

      console.log('Auto-optimize response:', { data, error });

      if (error) throw error;

      if (!data || !data.routes || !Array.isArray(data.routes)) {
        console.error('Invalid response structure:', data);
        throw new Error('Invalid response from auto-optimize function');
      }

      console.log(`Received ${data.routes.length} routes with ${data.summary?.total_deliveries || 0} deliveries`);

      setRouteMetrics(data);

      // Clear existing routes (check before removing)
      for (let i = 0; i < 20; i++) {
        try {
          if (map.current?.getLayer(`route-${i}`)) {
            map.current.removeLayer(`route-${i}`);
          }
          if (map.current?.getSource(`route-${i}`)) {
            map.current.removeSource(`route-${i}`);
          }
        } catch (e) {
          console.warn(`Could not remove route-${i}:`, e);
        }
      }

      // Clear existing markers
      stopMarkers.current.forEach(marker => marker.remove());
      stopMarkers.current = [];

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
            'line-opacity': 0.8
          }
        });

        // Add numbered markers for each stop
        route.visits.forEach((visit: RouteOrder) => {
          const stopEl = document.createElement('div');
          stopEl.style.width = '28px';
          stopEl.style.height = '28px';
          stopEl.style.borderRadius = '50%';
          stopEl.style.backgroundColor = color;
          stopEl.style.border = '2px solid white';
          stopEl.style.boxShadow = '0 2px 4px rgba(0,0,0,0.3)';
          stopEl.style.display = 'flex';
          stopEl.style.alignItems = 'center';
          stopEl.style.justifyContent = 'center';
          stopEl.style.fontWeight = 'bold';
          stopEl.style.fontSize = '12px';
          stopEl.style.color = 'white';
          stopEl.textContent = visit.sequence.toString();
          
          const marker = new mapboxgl.Marker(stopEl)
            .setLngLat(visit.coordinates)
            .setPopup(new mapboxgl.Popup().setHTML(`<strong>Stop ${visit.sequence}</strong><br/>${visit.orderId}<br/>${visit.address}`))
            .addTo(map.current!);
          
          stopMarkers.current.push(marker);
        });
      });

      toast.success(`✓ Auto-optimized! Created ${data.summary.total_routes} routes for ${data.summary.total_deliveries} deliveries`);
    } catch (error) {
      console.error('Auto-optimization error:', error);
      toast.error('Failed to auto-optimize routes');
    }
  };

  const optimizeSelectedOrders = async () => {
    // Collapse Orders on optimize
    setIsOrdersOpen(false);
    
    if (selectedOrderIds.size === 0) {
      toast.error('Please select orders to optimize');
      return;
    }

    const selectedOrders = orders.filter(o => selectedOrderIds.has(o.orderId) && o.coordinates);
    if (selectedOrders.length === 0) {
      toast.error('No selected orders with valid coordinates');
      return;
    }

    try {
      toast.info(`Optimizing routes for ${selectedOrders.length} selected orders...`);

      const deliveries = selectedOrders.map(order => ({
        orderId: order.orderId,
        address: order.fullAddress,
        coordinates: order.coordinates!,
        weight_kg: order.weight,
        priority: order.priority,
        window_start: order.windowStart,
        window_end: order.windowEnd,
      }));

      const { data, error } = await supabase.functions.invoke('calculate-route', {
        body: {
          coordinates: [ORIGIN_POINT.coordinates],
          deliveries
        }
      });

      if (error) throw error;

      setRouteMetrics(data);

      // Clear existing routes (check before removing)
      for (let i = 0; i < 20; i++) {
        try {
          if (map.current?.getLayer(`route-${i}`)) {
            map.current.removeLayer(`route-${i}`);
          }
          if (map.current?.getSource(`route-${i}`)) {
            map.current.removeSource(`route-${i}`);
          }
        } catch (e) {
          console.warn(`Could not remove route-${i}:`, e);
        }
      }

      // Clear existing markers
      stopMarkers.current.forEach(marker => marker.remove());
      stopMarkers.current = [];

      // Generate unique colors for each route using HSL color space
      const generateUniqueColor = (index: number, total: number): string => {
        const hue = (index * 360 / Math.max(total, 1)) % 360;
        const saturation = 70 + (index % 3) * 10; // Vary between 70-90%
        const lightness = 50 + (index % 2) * 10; // Vary between 50-60%
        return `hsl(${hue}, ${saturation}%, ${lightness}%)`;
      };
      
      data.routes.forEach((route: RouteResult, index: number) => {
        const color = generateUniqueColor(index, data.routes.length);
        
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

        // Add markers for all stops in this route
        route.visits.forEach((visit: any) => {
          const stopEl = document.createElement('div');
          stopEl.style.position = 'relative';
          stopEl.style.width = '28px';
          stopEl.style.height = '28px';
          stopEl.style.borderRadius = '50%';
          stopEl.style.backgroundColor = color;
          stopEl.style.border = '2px solid white';
          stopEl.style.boxShadow = '0 2px 4px rgba(0,0,0,0.3)';
          stopEl.style.display = 'flex';
          stopEl.style.alignItems = 'center';
          stopEl.style.justifyContent = 'center';
          stopEl.style.fontWeight = 'bold';
          stopEl.style.fontSize = '12px';
          stopEl.style.color = 'white';
          stopEl.textContent = visit.sequence.toString();
          
          const marker = new mapboxgl.Marker(stopEl)
            .setLngLat(visit.coordinates)
            .setPopup(new mapboxgl.Popup().setHTML(`<strong>Stop ${visit.sequence}</strong><br/>${visit.orderId}<br/>${visit.address}`))
            .addTo(map.current!);
          
          stopMarkers.current.push(marker);
        });
      });

      toast.success(`✓ Created ${data.summary.total_routes} optimized routes for ${data.summary.total_deliveries} deliveries`);
    } catch (error) {
      console.error('Route optimization error:', error);
      toast.error('Failed to optimize routes');
    }
  };

  const initializeMap = () => {
    if (!mapContainer.current) return;

    mapboxgl.accessToken = MAPBOX_TOKEN;
    
    const mapStyle = theme === 'dark' ? 'mapbox://styles/mapbox/dark-v11' : 'mapbox://styles/mapbox/light-v11';
    
    map.current = new mapboxgl.Map({
      container: mapContainer.current,
      style: mapStyle,
      center: [14.5058, 46.0569], // Ljubljana center
      zoom: 11,
      pitch: 0,
    });

    map.current.addControl(
      new mapboxgl.NavigationControl({
        visualizePitch: false,
      }),
      'top-right'
    );

    map.current.on('load', () => {
      setIsMapReady(true);
      toast.success('Map loaded!');
      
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
            ['==', ['get', 'congestion'], 'low'], '#10b981',
            ['==', ['get', 'congestion'], 'moderate'], '#f59e0b',
            ['==', ['get', 'congestion'], 'heavy'], '#ef4444',
            ['==', ['get', 'congestion'], 'severe'], '#dc2626',
            '#9ca3af'
          ]
        }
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

  const getPriorityColor = (priority: string) => {
    switch (priority.toLowerCase()) {
      case 'express': return 'destructive';
      case 'urgent': return 'default';
      case 'standard': return 'secondary';
      default: return 'outline';
    }
  };

  useEffect(() => {
    initializeMap();
    loadOrders();
    
    return () => {
      map.current?.remove();
    };
  }, [theme]);

  return (
    <div className="h-screen w-full flex bg-background">
      {isMapReady && (
        <>
          {/* Left Sidebar with Orders and Route Plan */}
          <div className="w-[480px] h-full flex flex-col border-r bg-background">
            {/* Action Buttons */}
            <div className="p-4 border-b flex flex-wrap gap-2">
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
                size="sm"
              >
                View Origin
              </Button>
              <Select value={selectedTimeWindow} onValueChange={setSelectedTimeWindow}>
                <SelectTrigger className="w-[140px] h-9">
                  <SelectValue placeholder="Time Window" />
                </SelectTrigger>
                <SelectContent>
                  {Array.from({ length: 12 }, (_, i) => {
                    const startHour = 8 + i;
                    const endHour = startHour + 2;
                    const timeWindow = `${startHour.toString().padStart(2, '0')}:00-${endHour.toString().padStart(2, '0')}:00`;
                    return (
                      <SelectItem key={timeWindow} value={timeWindow}>
                        {timeWindow}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
              <Button 
                onClick={autoOptimizeOrders}
                variant="default"
                className="bg-gradient-to-r from-primary to-purple-600"
                size="sm"
              >
                <TrendingUp className="h-4 w-4 mr-2" />
                Auto Optimize
              </Button>
              <Button 
                onClick={optimizeSelectedOrders}
                variant="default"
                className="bg-primary"
                disabled={selectedOrderIds.size === 0}
                size="sm"
              >
                <TrendingUp className="h-4 w-4 mr-2" />
                Optimize ({selectedOrderIds.size})
              </Button>
              <Button 
                onClick={toggleSelectAll}
                variant="outline"
                size="sm"
              >
                {selectedOrderIds.size === orders.length ? 'Deselect All' : 'Select All'}
              </Button>
              <Button 
                onClick={async () => {
                  try {
                    // Clear database tables
                    const { error: deliveriesError } = await supabase
                      .from('deliveries')
                      .delete()
                      .neq('id', '00000000-0000-0000-0000-000000000000');
                    
                    const { error: routesError } = await supabase
                      .from('routes')
                      .delete()
                      .neq('id', '00000000-0000-0000-0000-000000000000');
                    
                    if (deliveriesError) throw deliveriesError;
                    if (routesError) throw routesError;
                    
                    // Clear UI elements
                    stopMarkers.current.forEach(marker => marker.remove());
                    stopMarkers.current = [];
                    setRouteMetrics(null);
                    
                    for (let i = 0; i < 20; i++) {
                      try {
                        if (map.current?.getLayer(`route-${i}`)) {
                          map.current.removeLayer(`route-${i}`);
                        }
                        if (map.current?.getSource(`route-${i}`)) {
                          map.current.removeSource(`route-${i}`);
                        }
                      } catch (e) {
                        console.warn(`Could not remove route-${i}:`, e);
                      }
                    }
                    
                    toast.success('All routes and deliveries cleared from database');
                  } catch (error) {
                    console.error('Clear error:', error);
                    toast.error('Failed to clear database tables');
                  }
                }}
                variant="secondary"
                size="sm"
              >
                Clear Routes
              </Button>
            </div>

            {/* Collapsible Orders and Static Route Plan */}
            <div className="flex-1 flex flex-col overflow-hidden">
              {/* Orders Section - Collapsible */}
              <Collapsible open={isOrdersOpen} onOpenChange={setIsOrdersOpen} className="border-b border-border">
                <CollapsibleTrigger className="w-full p-3 flex items-center justify-between hover:bg-muted/50 bg-muted/30 transition-all duration-500">
                  <div className="flex items-center gap-2">
                    <Package className="h-4 w-4" />
                    <span className="font-semibold">Orders ({orders.length})</span>
                    {selectedOrderIds.size > 0 && (
                      <Badge variant="secondary">{selectedOrderIds.size} selected</Badge>
                    )}
                  </div>
                  {isOrdersOpen ? <ChevronUp className="h-5 w-5 transition-transform duration-500" /> : <ChevronDown className="h-5 w-5 transition-transform duration-500" />}
                </CollapsibleTrigger>
                <CollapsibleContent className="overflow-hidden transition-all duration-500 data-[state=open]:animate-accordion-down data-[state=closed]:animate-accordion-up">
                  <ScrollArea className="h-[calc(100vh-280px)] transition-all duration-500">
                    <div className="p-3 space-y-2">
                      {orders.map(order => (
                        <Card 
                          key={order.orderId}
                          className={`p-3 cursor-pointer transition-all duration-300 ${
                            selectedOrderIds.has(order.orderId) 
                              ? 'border-primary bg-primary/5' 
                              : ''
                          }`}
                          onClick={() => toggleOrderSelection(order.orderId)}
                        >
                          <div className="space-y-2">
                            <div className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={selectedOrderIds.has(order.orderId)}
                                onChange={() => toggleOrderSelection(order.orderId)}
                                className="cursor-pointer"
                                onClick={(e) => e.stopPropagation()}
                              />
                              <span className="font-semibold text-sm flex-1">{order.orderId}</span>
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
                              {order.coordinates && (
                                <div className="flex items-center justify-between">
                                  <span className="text-muted-foreground">Coords:</span>
                                  <span className="font-medium text-xs">{order.latitude?.toFixed(4)}, {order.longitude?.toFixed(4)}</span>
                                </div>
                              )}
                            </div>
                            
                            <div className="text-xs text-muted-foreground border-t pt-2 mt-2">
                              {order.fullAddress}
                            </div>
                          </div>
                        </Card>
                      ))}
                    </div>
                  </ScrollArea>
                </CollapsibleContent>
              </Collapsible>

              {/* Route Plan Section - Static (Not Collapsible) */}
              <div className="flex-1 flex flex-col border-t border-border overflow-hidden transition-all duration-500">
                <div className="p-3 border-b bg-muted/30 transition-all duration-500">
                  <div className="flex items-center gap-2">
                    <Truck className="h-4 w-4" />
                    <span className="font-semibold">Route Plan</span>
                    {routeMetrics && (
                      <Badge variant="secondary">{routeMetrics.summary.total_routes} routes</Badge>
                    )}
                  </div>
                </div>

                {routeMetrics && routeMetrics.routes && routeMetrics.routes.length > 0 ? (
                  <ScrollArea className="flex-1 transition-all duration-500">
                      <div className="p-3 space-y-3 transition-all duration-500">
                        {/* Summary Metrics */}
                        <div className="grid grid-cols-2 gap-2 text-xs transition-all duration-500">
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
                            <p className="font-semibold text-base text-amber-600">{(routeMetrics.summary.total_co2_kg * 1000).toFixed(0)} g</p>
                          </div>
                          <div className="p-2 bg-green-500/10 rounded border border-green-500/20">
                            <span className="text-muted-foreground block mb-1">Saved</span>
                            <p className="font-semibold text-base text-green-600">{(routeMetrics.summary.co2_saved_kg * 1000).toFixed(0)} g</p>
                          </div>
                          <div className="p-2 bg-muted/30 rounded">
                            <span className="text-muted-foreground block mb-1">Windows</span>
                            <p className="font-semibold text-base">{routeMetrics.summary.time_buckets_used?.length || 0}</p>
                          </div>
                        </div>

                        {/* Individual Routes */}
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
                                      <div className="font-medium text-sm">{route.vehicle?.name || 'Unknown Vehicle'}</div>
                                      <div className="text-xs text-muted-foreground">{route.time_bucket_label || 'N/A'}</div>
                                    </div>
                                  </div>
                                  <div className="text-right text-xs space-y-1">
                                    <div className="font-medium">{route.deliveries_count || 0} stops</div>
                                    <div className="text-muted-foreground">{route.weight_kg?.toFixed(1) || '0'}kg / {route.vehicle?.capacity_kg || 0}kg</div>
                                  </div>
                                </div>

                                 {/* Delivery Stops */}
                                 <div className="space-y-2">
                                   <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                                     <MapPin className="h-3 w-3" />
                                     <span>Delivery Stops</span>
                                   </div>
                                   <div className="max-h-[150px] overflow-y-auto border rounded-md">
                                     <div className="p-2 space-y-1">
                                       {route.visits && Array.isArray(route.visits) ? route.visits.map((visit: any, idx: number) => (
                                         <div 
                                           key={idx}
                                           className="flex items-start justify-between p-2 hover:bg-primary/10 rounded text-xs gap-2 cursor-pointer transition-colors"
                                           onClick={() => {
                                             if (map.current && visit.coordinates) {
                                               map.current.flyTo({
                                                 center: visit.coordinates,
                                                 zoom: 15,
                                                 duration: 1500
                                               });
                                               // Find and open the popup for this marker
                                               const marker = stopMarkers.current.find(m => {
                                                 const lngLat = m.getLngLat();
                                                 return lngLat.lng === visit.coordinates[0] && lngLat.lat === visit.coordinates[1];
                                               });
                                               if (marker) {
                                                 marker.togglePopup();
                                               }
                                             }
                                           }}
                                         >
                                           <div className="flex flex-col gap-1 flex-1 min-w-0">
                                             <div className="flex items-center gap-2">
                                               <span className="font-medium text-muted-foreground shrink-0">#{visit.sequence}</span>
                                               <span className="font-medium">{visit.orderId}</span>
                                             </div>
                                             <span className="text-muted-foreground break-words">{visit.address}</span>
                                             {(visit.arrival_time || visit.departure_time) && (
                                               <div className="text-xs text-muted-foreground mt-1">
                                                 {visit.arrival_time && <span>Arrive: {visit.arrival_time}</span>}
                                                 {visit.arrival_time && visit.departure_time && <span className="mx-1">→</span>}
                                                 {visit.departure_time && <span>Depart: {visit.departure_time}</span>}
                                               </div>
                                             )}
                                           </div>
                                           <div className="flex flex-col items-end gap-1 shrink-0">
                                             <Badge variant={visit.priority === 'express' ? 'destructive' : 'secondary'} className="text-xs">
                                               {visit.priority}
                                             </Badge>
                                             <span className="text-muted-foreground">{visit.weight_kg.toFixed(1)}kg</span>
                                           </div>
                                         </div>
                                       )) : <p className="p-2 text-xs text-muted-foreground">No visits data</p>}
                                     </div>
                                   </div>
                                 </div>

                                 {/* Route Segments */}
                                 <div className="space-y-2">
                                   <div className="text-xs font-medium text-muted-foreground">Route Segments</div>
                                   <div className="max-h-[150px] overflow-auto border rounded-md">
                                     <Table>
                                       <TableHeader className="sticky top-0 bg-background z-10">
                                         <TableRow>
                                           <TableHead className="text-xs h-6 py-1 w-8">#</TableHead>
                                           <TableHead className="text-xs h-6 py-1 min-w-[120px]">From → To</TableHead>
                                           <TableHead className="text-xs h-6 py-1 w-16">Dist</TableHead>
                                           <TableHead className="text-xs h-6 py-1 w-16">Time</TableHead>
                                           <TableHead className="text-xs h-6 py-1 w-16">CO₂</TableHead>
                                         </TableRow>
                                       </TableHeader>
                                       <TableBody>
                                         {route.segments && Array.isArray(route.segments) ? route.segments.map((seg) => (
                                           <TableRow key={seg.segment_number}>
                                             <TableCell className="text-xs py-1 font-medium">{seg.segment_number}</TableCell>
                                             <TableCell className="text-xs py-1 min-w-[120px] break-words">
                                               <div className="space-y-0.5">
                                                 <div className="font-medium">{seg.from_address.split(',')[0]}</div>
                                                 <div className="text-muted-foreground">→ {seg.to_address.split(',')[0]}</div>
                                               </div>
                                             </TableCell>
                                             <TableCell className="text-xs py-1 whitespace-nowrap">{seg.distance_km.toFixed(1)}km</TableCell>
                                             <TableCell className="text-xs py-1 whitespace-nowrap">{seg.time_minutes.toFixed(0)}m</TableCell>
                                             <TableCell className="text-xs py-1 text-green-600 whitespace-nowrap">{(seg.co2_kg * 1000).toFixed(0)}g</TableCell>
                                           </TableRow>
                                         )) : <TableRow><TableCell colSpan={5} className="text-xs text-muted-foreground text-center py-2">No segments data</TableCell></TableRow>}
                                       </TableBody>
                                     </Table>
                                   </div>
                                 </div>
                              </div>
                            </Card>
                          );
                        })}
                      </div>
                    </ScrollArea>
                ) : (
                  <div className="flex-1 flex items-center justify-center p-6 text-center transition-all duration-500">
                    <div className="text-muted-foreground transition-all duration-500">
                      <Truck className="h-12 w-12 mx-auto mb-3 opacity-50 transition-all duration-500" />
                      <p className="text-sm transition-all duration-500">Select orders and click "Optimize" to generate routes</p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Map Container */}
      <div className="flex-1 h-full relative">
        <div ref={mapContainer} className="absolute inset-0" />
        
        {/* Dark Mode Toggle - positioned below north control */}
        <div className="absolute top-[120px] right-[10px] z-10">
          <Button
            size="icon"
            variant="outline"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            className="h-[29px] w-[29px] bg-background border border-border shadow-sm"
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4" />
            ) : (
              <Moon className="h-4 w-4" />
            )}
          </Button>
        </div>
      </div>
      
      <style>{`
        .mapboxgl-ctrl-bottom-left,
        .mapboxgl-ctrl-bottom-right {
          display: none;
        }
      `}</style>
    </div>
  );
};
