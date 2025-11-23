import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Helper function to ensure counter-clockwise winding order (GeoJSON standard for outer rings)
function ensureCounterClockwise(ring: number[][]): number[][] {
  if (ring.length < 3) return ring;
  
  // Calculate signed area using shoelace formula
  let area = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    area += (ring[i + 1][0] - ring[i][0]) * (ring[i + 1][1] + ring[i][1]);
  }
  
  // If area is positive, ring is clockwise - reverse it
  if (area > 0) {
    return ring.reverse();
  }
  
  return ring;
}

interface OverpassResponse {
  elements: Array<{
    type: string;
    id: number;
    tags?: {
      name?: string;
      'name:sl'?: string;
      boundary?: string;
      admin_level?: string;
    };
    members?: Array<{
      type: string;
      ref: number;
      role: string;
      lat?: number;
      lon?: number;
      geometry?: Array<{ lat: number; lon: number }>;
    }>;
    geometry?: Array<{ lat: number; lon: number }>;
  }>;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    console.log('Fetching Ljubljana zone boundaries from OpenStreetMap...');
    
    // Overpass API query for Ljubljana area and its subdivisions
    // Using relation search for Ljubljana city and its districts
    const overpassQuery = `
[out:json][timeout:90];
// Get Ljubljana city area
area["name"="Ljubljana"]["boundary"="administrative"]["admin_level"="8"]->.a;
// Get all district relations within Ljubljana
(
  relation(area.a)["boundary"="administrative"];
  relation(area.a)["place"="suburb"];
  relation(area.a)["name"~"Četrtna skupnost"];
);
out geom;
    `.trim();

    const overpassUrl = 'https://overpass-api.de/api/interpreter';
    
    console.log('Sending Overpass query...');
    const response = await fetch(overpassUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: `data=${encodeURIComponent(overpassQuery)}`,
    });

    if (!response.ok) {
      throw new Error(`Overpass API error: ${response.status}`);
    }

    const data: OverpassResponse = await response.json();
    console.log(`Found ${data.elements.length} potential zones`);

    // Map zone names to our IDs - ALL 17 districts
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
      'Četrtna skupnost Center': 'center',
      'Četrtna skupnost Bežigrad': 'bezigrad',
      'Četrtna skupnost Vič': 'vic',
      'Četrtna skupnost Moste': 'moste',
      'Četrtna skupnost Šiška': 'siska',
      'Četrtna skupnost Rožnik': 'roznik',
      'Četrtna skupnost Črnuče': 'crnuce',
      'Četrtna skupnost Polje': 'polje',
      'Četrtna skupnost Jarše': 'jarse',
      'Četrtna skupnost Posavje': 'posavje',
      'Četrtna skupnost Golovec': 'golovec',
      'Četrtna skupnost Rudnik': 'rudnik',
      'Četrtna skupnost Trnovo': 'trnovo',
      'Četrtna skupnost Sostro': 'sostro',
      'Četrtna skupnost Dravlje': 'dravlje',
      'Četrtna skupnost Šmarna gora': 'smarna-gora',
      'Četrtna skupnost Šentvid': 'sentvid',
    };

    // Process zones - CRITICAL: Handle disconnected parts separately
    const zones = data.elements
      .filter(el => {
        const name = el.tags?.name || el.tags?.['name:sl'] || '';
        return el.type === 'relation' && name && (
          name.includes('Četrtna skupnost') || 
          Object.keys(zoneNameMap).includes(name)
        );
      })
      .flatMap(zone => {
        const name = zone.tags?.name || zone.tags?.['name:sl'] || '';
        const cleanName = name.replace('Četrtna skupnost ', '');
        const id = zoneNameMap[name] || zoneNameMap[cleanName] || cleanName.toLowerCase().replace(/\s+/g, '-');
        
        // Extract coordinates - CRITICAL: Each outer member is a SEPARATE polygon part
        const polygonParts: number[][][][] = [];
        
        if (zone.members) {
          const outerMembers = zone.members.filter(m => m.role === 'outer' && m.geometry);
          
          // CRITICAL FIX: Each outer member is a SEPARATE polygon, NOT concatenated together
          outerMembers.forEach((member, memberIndex) => {
            if (member.geometry) {
              const points: number[][] = member.geometry.map(point => [point.lon, point.lat]);
              
              // Close the polygon
              if (points.length > 0 && 
                  (points[0][0] !== points[points.length - 1][0] || 
                   points[0][1] !== points[points.length - 1][1])) {
                points.push([...points[0]]);
              }
              
              // Ensure counter-clockwise winding
              const ring = ensureCounterClockwise(points);
              
              // Each disconnected part becomes its own polygon
              polygonParts.push([ring]);
              
              console.log(`Zone ${name} part ${memberIndex + 1}: ${ring.length} points`);
            }
          });
        } else if (zone.geometry) {
          // Direct geometry - single polygon
          const points = zone.geometry.map(point => [point.lon, point.lat]);
          
          // Close the polygon
          if (points.length > 0 && 
              (points[0][0] !== points[points.length - 1][0] || 
               points[0][1] !== points[points.length - 1][1])) {
            points.push([...points[0]]);
          }
          
          // Ensure counter-clockwise winding
          const ring = ensureCounterClockwise(points);
          polygonParts.push([ring]);
        }
        
        // Return a separate zone entry for EACH disconnected part
        return polygonParts.map((coordinates, partIndex) => {
          const pointCount = coordinates.reduce((sum, ring) => sum + ring.length, 0);
          const uniqueId = polygonParts.length > 1 ? `${id}-part${partIndex + 1}` : id;
          const displayName = polygonParts.length > 1 ? `${name} (${partIndex + 1})` : name;
          
          return {
            id: uniqueId,
            name: displayName,
            baseId: id,  // Original zone ID for grouping
            baseName: name,  // Original zone name
            coordinates,
            osmId: zone.id,
            pointCount,
            partIndex: partIndex + 1,
            totalParts: polygonParts.length
          };
        });
      })
      .filter(zone => zone.coordinates.length > 0);

    console.log(`Processed ${zones.length} zone parts from ${new Set(zones.map(z => z.baseName)).size} zones`);
    zones.forEach(z => {
      if (z.totalParts > 1) {
        console.log(`  - ${z.name}: ${z.pointCount} points`);
      } else {
        console.log(`  - ${z.name}: ${z.pointCount} points`);
      }
    });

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