import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    console.log('Fetching Ljubljana districts from official city GIS API...');
    
    // Official Ljubljana Municipality GIS FeatureServer
    const arcgisUrl = 'https://pobude.ljubljana.si/arcgis/rest/services/MolPobudeSQL_P/MolCetrtneSkupnosti/FeatureServer/0/query?where=1=1&outFields=*&f=geojson';
    
    const response = await fetch(arcgisUrl);

    if (!response.ok) {
      throw new Error(`ArcGIS API error: ${response.status}`);
    }

    const geojson = await response.json();
    console.log(`Received GeoJSON with ${geojson.features?.length || 0} features`);

    // Map zone IDs for consistency
    const zoneNameMap: Record<string, string> = {
      'Center': 'center',
      'Bežigrad': 'bezigrad',
      'Vič': 'vic',
      'Moste': 'moste',
      'Šiška': 'siska',
      'Rožnik': 'roznik',
      'Črnuče': 'crnuce',
      'Polje': 'polje',
      'Jarše': 'jarse',
      'Posavje': 'posavje',
      'Golovec': 'golovec',
      'Rudnik': 'rudnik',
      'Trnovo': 'trnovo',
      'Sostro': 'sostro',
      'Dravlje': 'dravlje',
      'Šmarna gora': 'smarna-gora',
      'Šentvid': 'sentvid',
    };

    // Process features - keep GeoJSON structure
    const zones = geojson.features
      .filter((feature: any) => feature.geometry && feature.properties)
      .map((feature: any, index: number) => {
        const props = feature.properties;
        
        // Log available properties to see structure
        if (index === 0) {
          console.log('First feature properties:', Object.keys(props));
        }
        
        // Try multiple possible property names for district name
        const name = props.NAZIV || props.naziv || props.NAME || props.name || 
                     props.IME || props.ime || `District ${index + 1}`;
        
        const cleanName = name.replace('Četrtna skupnost ', '').replace('ČS ', '').trim();
        const id = zoneNameMap[cleanName] || zoneNameMap[name] || 
                   cleanName.toLowerCase().replace(/\s+/g, '-');
        
        console.log(`Zone: ${name} (${id})`);
        
        return {
          id,
          name: name,
          geometry: feature.geometry, // Keep full GeoJSON geometry
          properties: feature.properties,
        };
      });

    console.log(`Processed ${zones.length} districts from official city data`);

    return new Response(
      JSON.stringify({ 
        success: true, 
        zones,
        count: zones.length 
      }),
      { 
        headers: { 
          ...corsHeaders, 
          'Content-Type': 'application/json' 
        } 
      }
    );

  } catch (error) {
    console.error('Error fetching zones:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return new Response(
      JSON.stringify({ 
        error: errorMessage,
        success: false 
      }),
      { 
        status: 500,
        headers: { 
          ...corsHeaders, 
          'Content-Type': 'application/json' 
        } 
      }
    );
  }
});
