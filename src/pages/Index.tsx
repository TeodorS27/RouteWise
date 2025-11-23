import { CourierMap } from "@/components/CourierMap";
import { useEffect } from "react";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";

const Index = () => {
  const { toast } = useToast();

  useEffect(() => {
    const fetchAndUpdateZones = async () => {
      try {
        // CRITICAL: Clear old cached zone data to force fresh fetch
        localStorage.removeItem('ljubljanaZonesOSM');
        
        console.log('Fetching Ljubljana zones from OpenStreetMap...');
        const { data, error } = await supabase.functions.invoke('fetch-ljubljana-zones');
        
        if (error) throw error;
        
        if (data?.success && data?.zones?.length > 0) {
          console.log(`Successfully fetched ${data.zones.length} zones from OpenStreetMap`);
          console.log('Sample zone structure:', JSON.stringify(data.zones[0], null, 2));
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
      }
    };

    // Fetch zones on mount (only once)
    fetchAndUpdateZones();
  }, [toast]);

  return <CourierMap />;
};

export default Index;
