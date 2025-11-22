import { useEffect, useRef, useState } from 'react';
import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { toast } from 'sonner';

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

export const CourierMap = () => {
  const mapContainer = useRef<HTMLDivElement>(null);
  const map = useRef<mapboxgl.Map | null>(null);
  const courierMarker = useRef<mapboxgl.Marker | null>(null);
  const stopMarkers = useRef<mapboxgl.Marker[]>([]);
  
  const [mapboxToken, setMapboxToken] = useState('');
  const [isMapReady, setIsMapReady] = useState(false);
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
