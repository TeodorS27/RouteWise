import { useEffect, useRef, useState } from 'react';
import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import * as turf from '@turf/turf';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { toast } from 'sonner';
import { Search } from 'lucide-react';

interface CourierStop {
  id: string;
  coordinates: [number, number];
  type: 'stop' | 'destination';
  label: string;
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

// Ljubljana major zones with approximate boundaries
const LJUBLJANA_ZONES: Zone[] = [
  {
    id: 'center',
    name: 'Center',
    coordinates: [[
      [14.500, 46.045], [14.520, 46.045], [14.520, 46.060], [14.500, 46.060], [14.500, 46.045]
    ]]
  },
  {
    id: 'bezigrad',
    name: 'Bežigrad',
    coordinates: [[
      [14.480, 46.060], [14.520, 46.060], [14.520, 46.080], [14.480, 46.080], [14.480, 46.060]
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
    id: 'moste-polje',
    name: 'Moste-Polje',
    coordinates: [[
      [14.520, 46.030], [14.560, 46.030], [14.560, 46.060], [14.520, 46.060], [14.520, 46.030]
    ]]
  },
  {
    id: 'vic-rudnik',
    name: 'Vič-Rudnik',
    coordinates: [[
      [14.460, 46.020], [14.500, 46.020], [14.500, 46.045], [14.460, 46.045], [14.460, 46.020]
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
    id: 'sostro',
    name: 'Sostro',
    coordinates: [[
      [14.560, 46.045], [14.600, 46.045], [14.600, 46.075], [14.560, 46.075], [14.560, 46.045]
    ]]
  }
];

const ZONE_COLORS: Record<string, string> = {
  'center': '#3b82f6',      // blue
  'bezigrad': '#10b981',    // green
  'siska': '#f59e0b',       // amber
  'moste-polje': '#ef4444', // red
  'vic-rudnik': '#8b5cf6',  // purple
  'crnuce': '#ec4899',      // pink
  'sostro': '#14b8a6'       // teal
};

export const CourierMap = () => {
  const mapContainer = useRef<HTMLDivElement>(null);
  const map = useRef<mapboxgl.Map | null>(null);
  const courierMarker = useRef<mapboxgl.Marker | null>(null);
  const stopMarkers = useRef<mapboxgl.Marker[]>([]);
  const searchMarker = useRef<mapboxgl.Marker | null>(null);
  
  const [mapboxToken, setMapboxToken] = useState('');
  const [isMapReady, setIsMapReady] = useState(false);
  const [searchAddress, setSearchAddress] = useState('');
  const [courierPosition, setCourierPosition] = useState<CourierPosition>({
    coordinates: [14.5058, 46.0569] // Ljubljana default
  });
  
  const [stops, setStops] = useState<CourierStop[]>([
    { id: '1', coordinates: [14.5058, 46.0569], type: 'stop', label: 'Ljubljana Center' },
    { id: '2', coordinates: [14.5258, 46.0769], type: 'destination', label: 'Destination 1' },
    { id: '3', coordinates: [14.4858, 46.0369], type: 'stop', label: 'Stop 2' }
  ]);

  const initializeMap = () => {
    if (!mapContainer.current || !mapboxToken) return;

    mapboxgl.accessToken = mapboxToken;
    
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

    map.current.on('load', () => {
      setIsMapReady(true);
      toast.success('Map loaded! You can now track couriers.');
      
      // Add zone boundaries
      LJUBLJANA_ZONES.forEach(zone => {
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

        const zoneColor = ZONE_COLORS[zone.id];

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
      });

      // Add zone labels
      LJUBLJANA_ZONES.forEach(zone => {
        const center = turf.center(turf.polygon(zone.coordinates));
        new mapboxgl.Marker({ 
          element: createZoneLabel(zone.name),
          anchor: 'center'
        })
          .setLngLat(center.geometry.coordinates as [number, number])
          .addTo(map.current!);
      });
      
      // Add courier marker
      const el = document.createElement('div');
      el.className = 'courier-marker';
      el.style.backgroundImage = 'url(https://docs.mapbox.com/mapbox-gl-js/assets/custom_marker.png)';
      el.style.width = '40px';
      el.style.height = '40px';
      el.style.backgroundSize = '100%';
      el.style.borderRadius = '50%';
      el.style.border = '3px solid hsl(var(--primary))';
      
      courierMarker.current = new mapboxgl.Marker(el)
        .setLngLat(courierPosition.coordinates)
        .addTo(map.current!);
      
      // Add stop markers
      stops.forEach(stop => {
        const stopEl = document.createElement('div');
        stopEl.style.width = '20px';
        stopEl.style.height = '20px';
        stopEl.style.borderRadius = '50%';
        stopEl.style.backgroundColor = stop.type === 'destination' 
          ? 'hsl(var(--destructive))' 
          : 'hsl(var(--primary))';
        stopEl.style.border = '2px solid hsl(var(--background))';
        
        const marker = new mapboxgl.Marker(stopEl)
          .setLngLat(stop.coordinates)
          .setPopup(new mapboxgl.Popup().setHTML(`<strong>${stop.label}</strong>`))
          .addTo(map.current!);
        
        stopMarkers.current.push(marker);
      });
    });
  };

  const createZoneLabel = (name: string) => {
    const el = document.createElement('div');
    el.className = 'zone-label';
    el.textContent = name;
    el.style.padding = '4px 8px';
    el.style.backgroundColor = 'hsl(var(--background))';
    el.style.border = '1px solid hsl(var(--border))';
    el.style.borderRadius = '4px';
    el.style.fontSize = '12px';
    el.style.fontWeight = '600';
    el.style.color = 'hsl(var(--foreground))';
    el.style.pointerEvents = 'none';
    el.style.whiteSpace = 'nowrap';
    return el;
  };

  const searchAddressOnMap = async () => {
    if (!searchAddress || !mapboxToken) {
      toast.error('Please enter an address');
      return;
    }

    try {
      const response = await fetch(
        `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(searchAddress)}.json?access_token=${mapboxToken}&country=SI&proximity=14.5058,46.0569`
      );
      
      const data = await response.json();
      
      if (data.features && data.features.length > 0) {
        const [lng, lat] = data.features[0].center;
        const placeName = data.features[0].place_name;
        
        // Check which zone the address is in
        const point = turf.point([lng, lat]);
        let foundZone: string | null = null;
        
        for (const zone of LJUBLJANA_ZONES) {
          const polygon = turf.polygon(zone.coordinates);
          if (turf.booleanPointInPolygon(point, polygon)) {
            foundZone = zone.name;
            break;
          }
        }
        
        // Remove old marker if exists
        if (searchMarker.current) {
          searchMarker.current.remove();
        }
        
        // Add new marker
        const el = document.createElement('div');
        el.style.width = '30px';
        el.style.height = '30px';
        el.style.borderRadius = '50%';
        el.style.backgroundColor = 'hsl(var(--accent))';
        el.style.border = '3px solid hsl(var(--background))';
        el.style.boxShadow = '0 2px 4px rgba(0,0,0,0.3)';
        
        searchMarker.current = new mapboxgl.Marker(el)
          .setLngLat([lng, lat])
          .setPopup(
            new mapboxgl.Popup().setHTML(
              `<strong>${placeName}</strong>${foundZone ? `<br/>Zone: ${foundZone}` : ''}`
            )
          )
          .addTo(map.current!);
        
        // Fly to location
        map.current?.flyTo({
          center: [lng, lat],
          zoom: 15,
          duration: 2000
        });
        
        searchMarker.current.togglePopup();
        
        toast.success(foundZone ? `Found in ${foundZone} zone` : 'Location found');
      } else {
        toast.error('Address not found');
      }
    } catch (error) {
      console.error('Geocoding error:', error);
      toast.error('Failed to search address');
    }
  };

  useEffect(() => {
    if (isMapReady && courierMarker.current) {
      courierMarker.current.setLngLat(courierPosition.coordinates);
    }
  }, [courierPosition, isMapReady]);

  // Simulate courier movement (replace with real API calls to Java backend)
  const simulateCourierMovement = () => {
    const interval = setInterval(() => {
      setCourierPosition(prev => ({
        coordinates: [
          prev.coordinates[0] + (Math.random() - 0.5) * 0.01,
          prev.coordinates[1] + (Math.random() - 0.5) * 0.01
        ]
      }));
    }, 2000);
    
    return () => clearInterval(interval);
  };

  return (
    <div className="h-screen w-full flex flex-col bg-background">
      {!isMapReady && (
        <Card className="absolute top-4 left-1/2 -translate-x-1/2 z-10 p-4 max-w-md w-full mx-4">
          <h3 className="text-lg font-semibold mb-2">Enter Mapbox Token</h3>
          <p className="text-sm text-muted-foreground mb-3">
            Get your token from{' '}
            <a 
              href="https://mapbox.com" 
              target="_blank" 
              rel="noopener noreferrer"
              className="text-primary hover:underline"
            >
              mapbox.com
            </a>
          </p>
          <div className="flex gap-2">
            <Input
              type="text"
              placeholder="pk.eyJ1..."
              value={mapboxToken}
              onChange={(e) => setMapboxToken(e.target.value)}
              className="flex-1"
            />
            <Button onClick={initializeMap}>
              Load Map
            </Button>
          </div>
        </Card>
      )}
      
      {isMapReady && (
        <>
          <div className="absolute top-4 left-4 z-10 flex gap-2">
            <Button onClick={simulateCourierMovement} variant="secondary">
              Start Tracking
            </Button>
            <Button 
              onClick={() => {
                if (map.current) {
                  map.current.flyTo({ 
                    center: [14.5058, 46.0569], 
                    zoom: 13,
                    duration: 2000
                  });
                }
              }}
              variant="outline"
            >
              Zoom to Ljubljana
            </Button>
          </div>
          
          <Card className="absolute top-4 right-4 z-10 p-3 max-w-sm w-full">
            <div className="flex gap-2">
              <Input
                type="text"
                placeholder="Enter Ljubljana address..."
                value={searchAddress}
                onChange={(e) => setSearchAddress(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && searchAddressOnMap()}
                className="flex-1"
              />
              <Button onClick={searchAddressOnMap} size="icon">
                <Search className="h-4 w-4" />
              </Button>
            </div>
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
