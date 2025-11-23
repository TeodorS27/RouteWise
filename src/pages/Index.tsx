import { CourierMap } from "@/components/CourierMap";
import { useEffect, useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";

const Index = () => {
  const { toast } = useToast();
  const [zonesReady, setZonesReady] = useState(false);

  useEffect(() => {
  const fetchAndUpdateZones = async () => {
    try {
      // CRITICAL: Clear ALL zone caches
      localStorage.removeItem('ljubljanaZonesOSM');
      localStorage.removeItem('ljubljanaZones');
      sessionStorage.clear();
      
      console.log('Fetching Ljubljana zones from OpenStreetMap (all caches cleared)...');
        const { data, error } = await supabase.functions.invoke('fetch-ljubljana-zones');
        
        if (error) throw error;
        
        if (data?.success && data?.zones?.length > 0) {
          console.log(`Successfully fetched ${data.zones.length} zones from OpenStreetMap`);
          console.log(`Zone 0 has ${data.zones[0].coordinates[0].length} coordinate points`);
          // Store in localStorage for the map component to use
          localStorage.setItem('ljubljanaZonesOSM', JSON.stringify(data.zones));
          toast({
            title: "Zone Data Updated",
            description: `Loaded ${data.zones.length} accurate zone boundaries from OpenStreetMap`,
          });
        }
      } catch (error) {
        console.error('Error fetching zones:', error);
        toast({
          title: "Using Approximate Zones",
          description: "Could not fetch live zone data, using approximate boundaries",
          variant: "destructive",
        });
      } finally {
        // Always allow map to render after fetch attempt
        setZonesReady(true);
      }
    };

    // Fetch zones on mount (only once)
    fetchAndUpdateZones();
  }, [toast]);

  // Don't render map until zones are fetched
  if (!zonesReady) {
    return (
      <div className="w-full h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Loading zone boundaries...</p>
        </div>
      </div>
    );
  }

  return <CourierMap />;
};

export default Index;
