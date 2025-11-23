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
        // NUCLEAR OPTION: Clear EVERYTHING and force fresh fetch
        localStorage.clear();
        sessionStorage.clear();
        
        // Add timestamp to force cache bypass
        const timestamp = Date.now();
        console.log(`[${timestamp}] Forcing fresh zone fetch, all caches cleared`);
        
        const { data, error } = await supabase.functions.invoke('fetch-ljubljana-zones', {
          body: { timestamp } // Force new request
        });
        
        if (error) throw error;
        
        if (data?.success && data?.zones?.length > 0) {
          console.log(`[${timestamp}] Fetched ${data.zones.length} zones`);
          data.zones.forEach((zone: any) => {
            console.log(`  ${zone.name}: ${zone.coordinates.length} separate parts`);
          });
          
          // Store with timestamp
          localStorage.setItem('ljubljanaZonesOSM', JSON.stringify(data.zones));
          localStorage.setItem('zonesTimestamp', timestamp.toString());
          
          toast({
            title: "Fresh Zone Data Loaded",
            description: `${data.zones.length} districts with ${data.zones.reduce((sum: number, z: any) => sum + z.coordinates.length, 0)} separate parts`,
          });
        }
      } catch (error) {
        console.error('Error fetching zones:', error);
        toast({
          title: "Error Loading Zones",
          description: "Failed to fetch zone boundaries",
          variant: "destructive",
        });
      } finally {
        setZonesReady(true);
      }
    };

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
