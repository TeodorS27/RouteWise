import { supabase } from '@/integrations/supabase/client';

export const fetchAndSaveZones = async () => {
  try {
    const { data, error } = await supabase.functions.invoke('fetch-ljubljana-zones');
    
    if (error) throw error;
    
    if (data.success && data.zones) {
      console.log(`Fetched ${data.zones.length} zones from OpenStreetMap`);
      
      // Save each zone as a separate GeoJSON file
      for (const zone of data.zones) {
        const geojson = {
          type: 'Feature',
          properties: {
            id: zone.id,
            name: zone.name
          },
          geometry: {
            type: 'Polygon',
            coordinates: zone.coordinates
          }
        };
        
        // Save to public/zones/ directory
        const blob = new Blob([JSON.stringify(geojson, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${zone.id}.geojson`;
        a.click();
        URL.revokeObjectURL(url);
      }
      
      return data.zones;
    }
  } catch (error) {
    console.error('Error fetching zones:', error);
    return [];
  }
};

export const ZONE_FILES = [
  'center',
  'bezigrad',
  'vic',
  'moste',
  'siska',
  'roznik',
  'crnuce',
  'polje',
  'jarse',
  'posavje',
  'golovec',
  'rudnik',
  'trnovo',
  'sentvid',
  'dravlje'
];
